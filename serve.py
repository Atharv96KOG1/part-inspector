#!/usr/bin/env python3
"""Local server for Part Inspector. No internet needed: PC and Quest only need the same Wi-Fi/router
(or a USB cable with --usb).

  python3 serve.py          HTTPS on your local network (self-signed certificate)
  python3 serve.py --usb    plain HTTP on port 8080, for Quest over USB with `adb reverse`
                            (Quest opens http://localhost:8080 — full offline install works best this way)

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
MODELS = os.path.join(ROOT, "models")
REPORTS = os.path.join(ROOT, "reports")
CERT_DIR = os.path.join(ROOT, ".cert")
MODEL_EXT = {".igs", ".iges", ".stp", ".step", ".brep", ".brp", ".stl", ".obj", ".ply", ".glb", ".gltf",
             ".3mf", ".fbx", ".dae", ".amf", ".wrl", ".vrml", ".3ds"}
BLOCKED = (".cert", "serve.py", ".git", "reports")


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
    ap.add_argument("--port", type=int, default=None)
    a = ap.parse_args()
    port = a.port or (8080 if a.usb else 8443)
    os.makedirs(MODELS, exist_ok=True)
    handler = functools.partial(Handler, directory=ROOT)
    httpd = http.server.ThreadingHTTPServer(("0.0.0.0", port), handler)
    ip = lan_ip()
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
        print("First time: the browser warns about the certificate -> Advanced -> Proceed.\n")
    print(f"Models folder: {MODELS}")
    print("Press Ctrl+C to stop.")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sys.exit(main())
