# Build environment for the Linux desktop app: Go plus the GTK 4 and WebKitGTK
# 6.0 headers the window toolkit compiles against. Used by `package.sh
# linux-docker`; the repository is mounted at /src when it runs.
FROM golang:1.26-trixie

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential pkg-config git \
        libgtk-4-dev libwebkitgtk-6.0-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src
