#!/bin/bash
# Build a shareable FaithScreens.dmg (universal: Apple Silicon + Intel).
# Usage: ./build-dmg.sh
set -euo pipefail
cd "$(dirname "$0")"

APP_NAME="FaithScreens"
OUT_DIR="dist/${APP_NAME}-darwin-universal"
APP="$OUT_DIR/$APP_NAME.app"
STAGING="dist/dmg-staging"
DMG="dist/$APP_NAME.dmg"

echo "==> Packaging universal app (Apple Silicon + Intel)..."
npx electron-packager . "$APP_NAME" --platform=darwin --arch=universal --out=dist --overwrite --icon=assets/icon.icns \
  --ignore='^/dist' \
  --ignore='^/build-dmg\.sh' \
  --ignore='^/FaithScreens\.command' \
  --ignore='^/tools' \
  --ignore='^/test' \
  --ignore='^/web' \
  --ignore='^/\.git' \
  --ignore='^/assets/ESV Bible\.pdf' \
  --ignore='\.map$' \
  --ignore='^/node_modules/@napi-rs' \
  --ignore='^/node_modules/pdfjs-dist/(legacy|web|types|image_decoders|lib)' \
  --ignore='^/node_modules/pdfjs-dist/build/pdf\.(min|sandbox)' \
  --ignore='^/node_modules/pdfjs-dist/build/pdf\.worker\.(min|entry)'

echo "==> Installing app icon..."
cp assets/icon.icns "$APP/Contents/Resources/electron.icns"
/usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string electron.icns" "$APP/Contents/Info.plist" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Set :CFBundleIconFile electron.icns" "$APP/Contents/Info.plist"
touch "$APP"

echo "==> Ad-hoc signing (required to launch on Apple Silicon)..."
codesign --force --deep --sign - "$APP"

echo "==> Building DMG..."
rm -rf "$STAGING" "$DMG"
mkdir -p "$STAGING"
cp -R "$APP" "$STAGING/"
ln -s /Applications "$STAGING/Applications"
cat > "$STAGING/How to Install.txt" << 'EOF'
FAITHSCREENS - INSTALL

1. Drag "FaithScreens" onto the Applications folder icon.
2. Open it from Applications.

FIRST LAUNCH: macOS may say the app is from an unidentified developer.
If it will not open:
  - Open System Settings > Privacy & Security
  - Scroll down and press "Open Anyway" next to FaithScreens
  - Confirm. This is only needed once.

Your songs, services, and settings are stored on this Mac only, in
~/Library/Application Support/FaithScreens/
EOF
hdiutil create -volname "$APP_NAME" -srcfolder "$STAGING" -ov -format UDZO "$DMG" > /dev/null
rm -rf "$STAGING"

echo "==> Done:"
du -sh "$DMG"
