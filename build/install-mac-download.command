#!/bin/bash
# Installs Fantasy Live Scores. Downloads the official Electron framework,
# adds the app from the app-files folder, signs it for this Mac and installs it.
NAME="Fantasy Live Scores"
ELECTRON="45.5.0"
SHA_arm64="00d345b061064de7e6e2c02bec7ffa1adb7ef488fe4b673bd8ad3e059a182245"
SHA_x64="9ce4b0e25ce95e743b2d8f04ebfbfd76027060ff8b47829de22334fbdbdd4cc4"

finish() { echo; read -r -p "Press Return to close this window. " _; exit "$1"; }
fail() { echo; echo "Not installed: $1"; finish 1; }

echo "Installing $NAME..."
FILES="$(cd "$(dirname "$0")" && pwd)/app-files"
[ -f "$FILES/app.asar" ] || fail "the app-files folder is missing. Unzip the whole download and run this from the unzipped folder."
[ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || fail "this app needs macOS 13 or later."
if [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = "1" ]; then ARCH=arm64; SHA="$SHA_arm64"; else ARCH=x64; SHA="$SHA_x64"; fi
pgrep -f "$NAME.app/Contents/MacOS" >/dev/null && fail "$NAME is open. Quit it with Command+Q, then run this again."

WORK="$(mktemp -d)" || fail "could not create a temporary folder."
trap 'rm -rf "$WORK"' EXIT

echo
echo "Step 1 of 3: Downloading (about 115 MB)..."
curl -fL --retry 3 --progress-bar -o "$WORK/electron.zip" \
  "https://github.com/electron/electron/releases/download/v$ELECTRON/electron-v$ELECTRON-darwin-$ARCH.zip" \
  || fail "the download failed. Check your internet connection and run this again."
[ "$(shasum -a 256 "$WORK/electron.zip" | cut -d' ' -f1)" = "$SHA" ] \
  || fail "the download was damaged. Run this again."

echo "Step 2 of 3: Building the app..."
unzip -q "$WORK/electron.zip" -d "$WORK/out" || fail "could not unpack the download."
APP="$WORK/$NAME.app"
C="$APP/Contents"
build() {
  mv "$WORK/out/Electron.app" "$APP" &&
  mv "$C/MacOS/Electron" "$C/MacOS/$NAME" || return 1
  for kind in "" " (GPU)" " (Plugin)" " (Renderer)"; do
    helper="$C/Frameworks/$NAME Helper$kind.app"
    mv "$C/Frameworks/Electron Helper$kind.app" "$helper" &&
    mv "$helper/Contents/MacOS/Electron Helper$kind" "$helper/Contents/MacOS/$NAME Helper$kind" &&
    cat "$FILES/helpers/Helper$kind.plist" > "$helper/Contents/Info.plist" || return 1
  done
  # cat copies contents only, leaving the download markers behind
  cat "$FILES/Info.plist" > "$C/Info.plist" &&
  cat "$FILES/app.asar" > "$C/Resources/app.asar" &&
  cat "$FILES/icon.icns" > "$C/Resources/icon.icns" &&
  mv "$WORK/out/LICENSE" "$C/Resources/LICENSE.electron.txt" &&
  mv "$WORK/out/LICENSES.chromium.html" "$C/Resources/LICENSES.chromium.html" &&
  rm "$C/Resources/default_app.asar" "$C/Resources/electron.icns"
}
build || fail "could not build the app."
codesign --force --deep --sign - "$APP" >"$WORK/sign.log" 2>&1 && codesign --verify --deep "$APP" >>"$WORK/sign.log" 2>&1 \
  || { cat "$WORK/sign.log"; fail "macOS could not sign the app. Send a screenshot of this window."; }

echo "Step 3 of 3: Installing..."
DEST="/Applications"
if [ ! -w "$DEST" ]; then DEST="$HOME/Applications"; mkdir -p "$DEST"; fi
if [ -e "$DEST/$NAME.app" ]; then
  mv "$DEST/$NAME.app" "$WORK/previous.app" || fail "could not replace the old version in $DEST."
fi
if ! mv "$APP" "$DEST/"; then
  [ -e "$WORK/previous.app" ] && mv "$WORK/previous.app" "$DEST/$NAME.app"
  fail "could not copy the app to $DEST."
fi

echo
echo "Done! $NAME is in $DEST and is opening now."
open "$DEST/$NAME.app"
finish 0
