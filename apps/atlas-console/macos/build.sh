#!/bin/bash
# Builds Atlas.app from Atlas.swift and installs it in ~/Applications. Run via `make app`.
# The app runs the console from this checkout (AtlasConsoleDir) with the node found now (AtlasNodePath).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CONSOLE_DIR="$(dirname "$HERE")"
BUILD="$HERE/build"
APP="$BUILD/Atlas.app"
DEST="${ATLAS_APP_DEST:-$HOME/Applications}"
NODE="$(command -v node || true)"
[[ -n "$NODE" ]] || { echo "node not found on PATH; install Node 22 first" >&2; exit 1; }

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

# Server and editor dependencies (quick when nothing changed), so the app never runs with stale ones.
(cd "$CONSOLE_DIR" && npm install --silent)

echo "compiling…"
swiftc -O -o "$APP/Contents/MacOS/Atlas" "$HERE/Atlas.swift" \
  -framework Cocoa -framework WebKit -framework UserNotifications -framework ServiceManagement

echo "drawing icon…"
ICONSET="$BUILD/AppIcon.iconset"
rm -rf "$ICONSET"; mkdir -p "$ICONSET"
swift "$HERE/icon.swift" "$BUILD/icon-1024.png"
for s in 16 32 128 256 512; do
  sips -z $s $s "$BUILD/icon-1024.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$BUILD/icon-1024.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Atlas</string>
  <key>CFBundleDisplayName</key><string>Atlas</string>
  <key>CFBundleIdentifier</key><string>com.lifeos.atlas</string>
  <key>CFBundleExecutable</key><string>Atlas</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>$(date +%Y%m%d%H%M)</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>AtlasConsoleDir</key><string>$CONSOLE_DIR</string>
  <key>AtlasNodePath</key><string>$NODE</string>
</dict>
</plist>
PLIST

# Ad-hoc signature: enough for notifications and Open at Login on this Mac (not for distribution).
codesign --force --deep --sign - "$APP" >/dev/null

mkdir -p "$DEST"
# Replace a running copy: quit it normally so it stops its server, then clear any orphaned server.
osascript -e 'tell application id "com.lifeos.atlas" to quit' 2>/dev/null || true
for _ in 1 2 3 4 5; do pgrep -x Atlas >/dev/null || break; sleep 1; done
pkill -TERM -f "node server.mjs" 2>/dev/null || true
rm -rf "$DEST/Atlas.app"
cp -R "$APP" "$DEST/"
echo "installed $DEST/Atlas.app (console: $CONSOLE_DIR)"
