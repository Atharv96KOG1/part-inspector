#!/usr/bin/env python3
"""Local server for Part Inspector. No internet needed: PC and Quest only need the same Wi-Fi/router
(or a USB cable with --usb).

  python3 serve.py          HTTPS on your local network (self-signed certificate)
  python3 serve.py --usb    plain HTTP on port 8080, for Quest over USB with `adb reverse`
                            (Quest opens http://localhost:8080 — full offline install works best this way)
  python3 serve.py --both   HTTP on 8080 (this computer) and HTTPS on 8443 (Quest on Wi-Fi) together

Environment (used by Docker): PUBLIC_HOST = this computer's LAN IP for the certificate and the printed
address; MODELS_DIR, REPORTS_DIR, CERT_DIR = where models are read and reports / certificate are kept.

Put CAD/mesh files in the "models" folder: they show up in the app's list.
Reports saved from the headset ("Save all to PC") land in the "reports" folder.
"""
import argparse
import functools
import http.server
import json
import os
import socket
import ssl
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
MODELS = os.environ.get("MODELS_DIR") or os.path.join(ROOT, "models")
REPORTS = os.environ.get("REPORTS_DIR") or os.path.join(ROOT, "reports")
CERT_DIR = os.environ.get("CERT_DIR") or os.path.join(ROOT, ".cert")
MODEL_EXT = {".igs", ".iges", ".stp", ".step", ".brep", ".brp", ".stl", ".obj", ".ply", ".glb", ".gltf",
             ".3mf", ".fbx", ".dae", ".amf", ".wrl", ".vrml", ".3ds"}
BLOCKED = (".cert", "serve.py", ".git", "reports", ".github", "Dockerfile", "compose.yaml", ".dockerignore")


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # no packet is sent; picks the LAN interface
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".wasm": "application/wasm",
        ".webmanifest": "application/manifest+json",
        ".svg": "image/svg+xml",
    }

    def do_GET(self):
        path = self.path.split("?")[0]
        if any(part in BLOCKED for part in path.split("/")):
            self.send_error(404)
            return
        if path == "/api/models":
            os.makedirs(MODELS, exist_ok=True)
            items = [
                {"name": f, "size": os.path.getsize(os.path.join(MODELS, f))}
                for f in sorted(os.listdir(MODELS))
                if os.path.splitext(f)[1].lower() in MODEL_EXT
            ]
            body = json.dumps(items).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def translate_path(self, path):
        clean = path.split("?")[0].split("#")[0]
        if clean.startswith("/models/") and os.path.abspath(MODELS) != os.path.join(ROOT, "models"):
            name = os.path.basename(clean)
            return os.path.join(MODELS, name)
        return super().translate_path(path)

    def log_message(self, fmt, *args):
        if os.environ.get("QUIET_LOG") and " 200 " in (fmt % args) + " ":
            return
        super().log_message(fmt, *args)

    def do_POST(self):
        from urllib.parse import urlparse, parse_qs
        u = urlparse(self.path)
        if u.path != "/api/save":
            self.send_error(404)
            return
        q = parse_qs(u.query)
        clean = lambda v: "".join(c for c in v if c.isalnum() or c in "._-")[:120]
        folder, name = clean(q.get("folder", ["report"])[0]), clean(q.get("name", ["file"])[0])
        length = int(self.headers.get("Content-Length", 0))
        if not folder or not name or name.startswith(".") or length > 500 * 1024 * 1024:
            self.send_error(400)
            return
        out_dir = os.path.join(REPORTS, folder)
        os.makedirs(out_dir, exist_ok=True)
        with open(os.path.join(out_dir, name), "wb") as f:
            remaining = length
            while remaining > 0:
                chunk = self.rfile.read(min(remaining, 1 << 20))
                if not chunk:
                    break
                f.write(chunk)
                remaining -= len(chunk)
        body = json.dumps({"saved": f"reports/{folder}/{name}"}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        if self.path.startswith(("/api/", "/models/")):
            # the installed app (hosted on GitHub Pages) talks to this PC: allow it
            self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Content-Length", "0")
        self.end_headers()


def ensure_cert(ip):
    """Self-signed certificate for this IP, kept in CERT_DIR and made again only when the IP changes."""
    os.makedirs(CERT_DIR, exist_ok=True)
    cert, key, ipfile = (os.path.join(CERT_DIR, n) for n in ("cert.pem", "key.pem", "ip.txt"))
    if os.path.exists(cert) and os.path.exists(ipfile) and open(ipfile).read().strip() == ip:
        return cert, key
    print("Creating self-signed certificate for", ip)
    subprocess.run([
        "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "825",
        "-keyout", key, "-out", cert, "-subj", "/CN=part-inspector",
        "-addext", f"subjectAltName=IP:{ip},IP:127.0.0.1,DNS:localhost",
    ], check=True, capture_output=True)
    with open(ipfile, "w") as f:
        f.write(ip)
    return cert, key


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--usb", action="store_true", help="plain HTTP for adb reverse (http://localhost)")
    ap.add_argument("--both", action="store_true", help="HTTP on 8080 and HTTPS on 8443 at the same time")
    ap.add_argument("--port", type=int, default=None)
    a = ap.parse_args()
    os.makedirs(MODELS, exist_ok=True)
    os.makedirs(REPORTS, exist_ok=True)
    handler = functools.partial(Handler, directory=ROOT)
    ip = os.environ.get("PUBLIC_HOST") or lan_ip()
    if a.both:
        import threading
        plain = http.server.ThreadingHTTPServer(("0.0.0.0", 8080), handler)
        threading.Thread(target=plain.serve_forever, daemon=True).start()
        print("\nOn this computer open:  http://localhost:8080")
        port = 8443
    else:
        port = a.port or (8080 if a.usb else 8443)
    httpd = http.server.ThreadingHTTPServer(("0.0.0.0", port), handler)
    if a.usb:
        print(f"\nServing on http://localhost:{port}")
        print(f"On the PC run:   adb reverse tcp:{port} tcp:{port}")
        print(f"On the Quest open Meta Quest Browser:  http://localhost:{port}\n")
    else:
        cert, key = ensure_cert(ip)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        print(f"\nOn the Quest open Meta Quest Browser:  https://{ip}:{port}")
        if ip.startswith("172.") and not os.environ.get("PUBLIC_HOST"):
            print("(Inside Docker: set PUBLIC_HOST to this computer's Wi-Fi IP so the Quest address is right.)")
        print("First time: the browser warns about the certificate -> Advanced -> Proceed.\n")
    print(f"Models folder: {MODELS}   Reports folder: {REPORTS}", flush=True)
    print("Press Ctrl+C to stop.")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sys.exit(main())
