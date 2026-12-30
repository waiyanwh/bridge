#!/bin/sh
# Installs Bridge for the current user from the unpacked archive:
# the binary into ~/.local/bin and a launcher entry with its icon.
# Needs GTK 4 and WebKitGTK 6.0 (libgtk-4-1 and libwebkitgtk-6.0-4 on Debian and Ubuntu).
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
bin="${XDG_BIN_HOME:-$HOME/.local/bin}"
data="${XDG_DATA_HOME:-$HOME/.local/share}"

install -D -m 0755 "$here/bridge-desktop" "$bin/bridge-desktop"
install -D -m 0644 "$here/bridge-desktop.png" "$data/icons/hicolor/256x256/apps/bridge-desktop.png"
mkdir -p "$data/applications"
sed "s|^Exec=.*|Exec=$bin/bridge-desktop|" "$here/bridge-desktop.desktop" > "$data/applications/bridge-desktop.desktop"

if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$data/applications" >/dev/null 2>&1 || true
fi

echo "Bridge is installed. Start it from your application launcher, or run: $bin/bridge-desktop"
