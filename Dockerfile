# Part Inspector: offline WebXR inspection app for Meta Quest, served by serve.py.
#
#   docker build -t part-inspector .          builds, and runs every test first (a failing test stops the build)
#   docker run --rm -p 8080:8080 -p 8443:8443 -e PUBLIC_HOST=<this computer's Wi-Fi IP> part-inspector
#
# Then: this computer -> http://localhost:8080 ; Quest on the same Wi-Fi -> https://<that IP>:8443

# ---- 1. test: syntax, 3-2-1 math, IGES import ----
FROM node:20-bookworm-slim AS test
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY . .
RUN sh tests/run.sh && touch /tests-passed

# ---- 2. runtime: small Python image, no Node ----
FROM python:3.12-slim-bookworm AS runtime
ARG VERSION=dev
LABEL org.opencontainers.image.title="Part Inspector" \
      org.opencontainers.image.description="Offline WebXR inspection of machined parts on Meta Quest (IGES/STEP/STL overlay, 3-2-1, HITL report)" \
      org.opencontainers.image.source="https://github.com/Atharv96KOG1/part-inspector" \
      org.opencontainers.image.version="${VERSION}"
# openssl makes the self-signed HTTPS certificate the Quest needs for WebXR on Wi-Fi
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 10001 --create-home --shell /usr/sbin/nologin app \
 && mkdir -p /data/reports /data/cert && chown -R app:app /data
WORKDIR /app
COPY --chown=app:app . .
# the build only continues if the test stage passed
COPY --from=test /tests-passed /tmp/tests-passed
ENV PYTHONUNBUFFERED=1 \
    REPORTS_DIR=/data/reports \
    CERT_DIR=/data/cert \
    PUBLIC_HOST=""
USER app
EXPOSE 8080 8443
VOLUME ["/data/reports", "/data/cert"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python3 -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/index.html', timeout=4).status == 200 else 1)"
CMD ["python3", "serve.py", "--both"]
