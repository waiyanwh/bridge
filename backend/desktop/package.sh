#!/usr/bin/env bash
# Builds and packages the Bridge desktop app.
#
#   ./package.sh macos      Bridge.app (universal) and a .dmg     needs macOS
#   ./package.sh windows    .exe for amd64 and arm64, an installer when makensis is installed
#   ./package.sh linux      binary, .deb, .rpm and .tar.gz        needs Linux with GTK 4 and WebKitGTK 6.0
#   ./package.sh linux-docker [arch]   the same inside Docker, from any host (arch: amd64 or arm64)
#   ./package.sh icons      regenerate the icon files from build/appicon.svg's 1024px render
#
# Environment:
#   VERSION               version to stamp, for example v1.2.0 (default: git describe, else "dev")
#   SKIP_FRONTEND=1       reuse frontend/dist instead of rebuilding it
#   MACOS_SIGN_IDENTITY   Developer ID to sign with (default: ad-hoc, which only runs on this Mac
#                         without a Gatekeeper warning)
#
# Output goes to bin/desktop/ at the repository root.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
OUT="$ROOT/bin/desktop"
WORK="$OUT/.work"
TOOLS="$ROOT/bin/tools"

VERSION="${VERSION:-$(git -C "$ROOT" describe --tags --always --dirty 2>/dev/null || echo dev)}"
# 1.2.0-beta.2 from v1.2.0-beta.2
PLAIN_VERSION="${VERSION#v}"
# 1.2.0: what Info.plist, Windows resources and installers accept.
NUMERIC_VERSION="$(printf '%s' "$PLAIN_VERSION" | sed -nE 's/^([0-9]+(\.[0-9]+){0,2}).*/\1/p')"
NUMERIC_VERSION="${NUMERIC_VERSION:-0.0.0}"
while [ "$(printf '%s' "$NUMERIC_VERSION" | tr -cd '.' | wc -c | tr -d ' ')" -lt 2 ]; do
    NUMERIC_VERSION="$NUMERIC_VERSION.0"
done
BUILD_TIME="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

GO_TAGS="production"
LDFLAGS="-s -w -X main.version=$VERSION -X main.buildTime=$BUILD_TIME"

say() { printf '\n==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# The Wails command-line tool, at the version of the library in go.mod. It is
# installed into bin/tools, not into the user's Go bin directory.
wails3() {
    local version tool
    version="$(cd "$HERE" && go list -m -f '{{.Version}}' github.com/wailsapp/wails/v3)"
    # Named per host platform: linux-docker mounts the repository, so bin/tools
    # is shared and the macOS binary must not be picked up inside the container.
    tool="$TOOLS/wails3-$version-$(go env GOHOSTOS)-$(go env GOHOSTARCH)"
    if [ ! -x "$tool" ]; then
        say "Installing the Wails tool $version into bin/tools" >&2
        mkdir -p "$TOOLS"
        (cd "$TOOLS" && GOBIN="$TOOLS" GOFLAGS=-mod=mod go install "github.com/wailsapp/wails/v3/cmd/wails3@$version") >&2
        mv "$TOOLS/wails3" "$tool"
    fi
    "$tool" "$@"
}

# Fills the __VERSION__ placeholders of a template.
render() {
    sed -e "s/__VERSION__/$PLAIN_VERSION/g" -e "s/__NUMERIC_VERSION__/$NUMERIC_VERSION/g" "$1" > "$2"
}

# Builds the web application and puts it where main.go embeds it from.
frontend() {
    if [ "${SKIP_FRONTEND:-}" != "1" ]; then
        say "Building the web application"
        (cd "$ROOT/frontend" && npm ci && npm run build)
    fi
    [ -f "$ROOT/frontend/dist/index.html" ] || die "frontend/dist is missing; run without SKIP_FRONTEND"
    rm -rf "$HERE/dist"
    cp -R "$ROOT/frontend/dist" "$HERE/dist"
}

prepare() {
    mkdir -p "$OUT" "$WORK"
    frontend
}

build_macos() {
    [ "$(uname -s)" = "Darwin" ] || die "the macOS app has to be built on macOS"
    prepare

    local arch
    for arch in arm64 amd64; do
        say "Compiling for macOS $arch"
        (cd "$HERE" && CGO_ENABLED=1 GOOS=darwin GOARCH="$arch" \
            MACOSX_DEPLOYMENT_TARGET=13.0 \
            CGO_CFLAGS="-mmacosx-version-min=13.0" CGO_LDFLAGS="-mmacosx-version-min=13.0" \
            go build -tags "$GO_TAGS" -trimpath -buildvcs=false -ldflags "$LDFLAGS" -o "$WORK/Bridge-darwin-$arch" .)
    done

    say "Assembling Bridge.app"
    local app="$OUT/Bridge.app"
    rm -rf "$app"
    mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
    lipo -create -output "$app/Contents/MacOS/Bridge" "$WORK/Bridge-darwin-arm64" "$WORK/Bridge-darwin-amd64"
    cp "$HERE/build/darwin/icons.icns" "$app/Contents/Resources/icons.icns"
    render "$HERE/build/darwin/Info.plist" "$app/Contents/Info.plist"
    plutil -lint "$app/Contents/Info.plist" >/dev/null

    if [ -n "${MACOS_SIGN_IDENTITY:-}" ]; then
        say "Signing with $MACOS_SIGN_IDENTITY"
        codesign --force --options runtime --timestamp --sign "$MACOS_SIGN_IDENTITY" "$app"
    else
        say "Signing ad hoc (set MACOS_SIGN_IDENTITY to sign for distribution)"
        codesign --force --sign - "$app"
    fi
    codesign --verify --strict "$app"

    say "Creating the disk image"
    local dmg="$OUT/Bridge-$PLAIN_VERSION-macos-universal.dmg"
    local staging="$WORK/dmg"
    rm -rf "$staging" "$dmg"
    mkdir -p "$staging"
    cp -R "$app" "$staging/Bridge.app"
    ln -s /Applications "$staging/Applications"
    hdiutil create -quiet -volname "Bridge" -srcfolder "$staging" -fs HFS+ -format UDZO -ov "$dmg"
    if [ -n "${MACOS_SIGN_IDENTITY:-}" ]; then
        codesign --force --timestamp --sign "$MACOS_SIGN_IDENTITY" "$dmg"
    fi
    rm -rf "$staging"

    say "Done: $app"
    say "Done: $dmg"
}

build_windows() {
    prepare

    local arch binaries=()
    for arch in amd64 arm64; do
        say "Compiling for Windows $arch"
        render "$HERE/build/windows/info.json" "$WORK/info.json"
        render "$HERE/build/windows/wails.exe.manifest" "$WORK/wails.exe.manifest"
        # Icon, version information and the DPI manifest, linked in by the Go toolchain.
        wails3 generate syso -arch "$arch" -icon "$HERE/build/windows/icon.ico" \
            -manifest "$WORK/wails.exe.manifest" -info "$WORK/info.json" \
            -out "$HERE/wails_windows_$arch.syso" >/dev/null
        (cd "$HERE" && CGO_ENABLED=0 GOOS=windows GOARCH="$arch" \
            go build -tags "$GO_TAGS" -trimpath -buildvcs=false -ldflags "$LDFLAGS -H windowsgui" \
            -o "$OUT/Bridge-$PLAIN_VERSION-windows-$arch.exe" .)
        rm -f "$HERE/wails_windows_$arch.syso"
        binaries+=("$OUT/Bridge-$PLAIN_VERSION-windows-$arch.exe")
        say "Done: $OUT/Bridge-$PLAIN_VERSION-windows-$arch.exe"
    done

    if ! command -v makensis >/dev/null 2>&1; then
        say "makensis is not installed: skipping the installer (the .exe files run on their own)"
        return
    fi

    say "Building the installer"
    local nsis="$WORK/nsis"
    rm -rf "$nsis"
    mkdir -p "$nsis"
    cp "$HERE/build/windows/nsis/"*.ns[ih] "$nsis/"
    cp "$HERE/build/windows/icon.ico" "$WORK/icon.ico"
    # Microsoft's small WebView2 installer, run only on machines that lack the runtime.
    wails3 generate webview2bootstrapper -dir "$nsis" >/dev/null
    local installer="$OUT/Bridge-$PLAIN_VERSION-windows-setup.exe"
    (cd "$nsis" && makensis -V2 \
        -DWAILS_INSTALL_SCOPE=user -DREQUEST_EXECUTION_LEVEL=user \
        -DINFO_PRODUCTVERSION="$NUMERIC_VERSION" \
        -DARG_WAILS_AMD64_BINARY="${binaries[0]}" -DARG_WAILS_ARM64_BINARY="${binaries[1]}" \
        -DOUTPUT_FILE="$installer" project.nsi)
    say "Done: $installer"
}

build_linux() {
    [ "$(uname -s)" = "Linux" ] || die "the Linux app has to be built on Linux; use: ./package.sh linux-docker"
    prepare

    local arch
    arch="$(go env GOARCH)"
    local stage="$WORK/linux-$arch"
    rm -rf "$stage"
    mkdir -p "$stage"

    say "Compiling for Linux $arch"
    (cd "$HERE" && CGO_ENABLED=1 GOOS=linux GOARCH="$arch" \
        go build -tags "$GO_TAGS" -trimpath -buildvcs=false -ldflags "$LDFLAGS" -o "$stage/bridge-desktop" .)

    say "Packaging"
    # Debian sorts "1.2.0~beta.2" before "1.2.0"; a hyphen would mean a package revision.
    local package_version="${PLAIN_VERSION//-/\~}"
    case "$package_version" in [0-9]*) ;; *) package_version="0.0.0~$package_version" ;; esac
    sed -e "s|\${GOARCH}|$arch|g" -e "s|\${PACKAGE_VERSION}|$package_version|g" -e "s|\${BINARY}|$stage/bridge-desktop|g" \
        "$HERE/build/linux/nfpm.yaml" > "$stage/nfpm.yaml"
    # The tool names its output bridge-desktop.deb and .rpm. Add version and
    # architecture, or the amd64 and arm64 release assets overwrite each other.
    local rpm_arch="$arch"
    case "$arch" in amd64) rpm_arch=x86_64 ;; arm64) rpm_arch=aarch64 ;; esac
    local format name
    for format in deb rpm; do
        (cd "$HERE" && wails3 tool package -name bridge-desktop -format "$format" -config "$stage/nfpm.yaml" -out "$OUT" >/dev/null)
        case "$format" in
            deb) name="bridge-desktop_${PLAIN_VERSION}_$arch.deb" ;;
            rpm) name="bridge-desktop-$PLAIN_VERSION-1.$rpm_arch.rpm" ;;
        esac
        mv -f "$OUT/bridge-desktop.$format" "$OUT/$name"
    done

    # For distributions without a package: unpack anywhere and run ./install.sh.
    local bundle="$stage/bridge-desktop-$PLAIN_VERSION-linux-$arch"
    mkdir -p "$bundle"
    cp "$stage/bridge-desktop" "$HERE/build/linux/bridge-desktop.desktop" "$HERE/build/linux/install.sh" "$bundle/"
    cp "$HERE/build/linux/icons/256x256.png" "$bundle/bridge-desktop.png"
    tar -C "$stage" -czf "$OUT/bridge-desktop-$PLAIN_VERSION-linux-$arch.tar.gz" "$(basename "$bundle")"

    say "Done: $(ls "$OUT" | grep -E "linux|\.deb$|\.rpm$" | tr '\n' ' ')"
}

build_linux_docker() {
    command -v docker >/dev/null 2>&1 || die "Docker is required"
    local arch="${1:-$(go env GOARCH)}"
    local image="bridge-desktop-builder:$arch"

    # The web application is built on the host: it does not depend on the platform.
    prepare

    say "Building the Linux builder image for $arch"
    docker build --platform "linux/$arch" -t "$image" -f "$HERE/build/linux/Dockerfile" "$HERE/build/linux"

    say "Building inside Docker"
    docker run --rm --platform "linux/$arch" \
        -v "$ROOT:/src" \
        -v bridge-desktop-gomod:/go/pkg/mod \
        -v "bridge-desktop-gocache-$arch:/root/.cache/go-build" \
        -e VERSION="$VERSION" -e SKIP_FRONTEND=1 -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
        "$image" \
        bash -c 'git config --global --add safe.directory /src; /src/backend/desktop/package.sh linux; status=$?; chown -R "$HOST_UID:$HOST_GID" /src/bin /src/backend/desktop/dist 2>/dev/null; exit $status'
}

build_icons() {
    local source="${1:-}"
    [ -f "$source" ] || die "usage: ./package.sh icons <1024px png rendered from build/appicon.svg>"
    command -v sips >/dev/null 2>&1 || die "icons are regenerated on macOS (needs sips)"
    sips -Z 512 "$source" --out "$HERE/build/appicon.png" >/dev/null
    wails3 generate icons -input "$source" \
        -macfilename "$HERE/build/darwin/icons.icns" \
        -windowsfilename "$HERE/build/windows/icon.ico" \
        -linuxoutputdir "$HERE/build/linux/icons" >/dev/null
    say "Icons regenerated under build/"
}

case "${1:-}" in
    macos) build_macos ;;
    windows) build_windows ;;
    linux) build_linux ;;
    linux-docker) build_linux_docker "${2:-}" ;;
    icons) build_icons "${2:-}" ;;
    *) sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
