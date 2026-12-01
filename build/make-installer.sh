#!/bin/sh
# Builds the Windows installer on Linux with native tools (no Wine needed).
set -e
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
npx electron-builder --win dir --x64
PLUGINS=$(dirname "$(find "$HOME/.cache/electron-builder" -path '*x86-unicode/WinShell.dll' | head -1)")
rm -f dist/*.exe dist/*.nsis.7z dist/win-unpacked/resources/elevate.exe
makensis -V2 -DVERSION="$VERSION" -DPLUGINS="$PLUGINS" -DAPPDIR="$PWD/dist/win-unpacked" \
  -DOUTFILE="$PWD/dist/FantasyLiveScores-Setup-$VERSION.exe" build/installer.nsi
