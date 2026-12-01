#!/bin/bash
# Installs Fantasy Live Scores from the five downloaded parts.
NAME="Fantasy Live Scores"
PREFIX="FantasyLiveScores-mac-1.2.1.part"
EXPECTED="04f1d8393ccd5af4ac22944554102fe1029c7e1ea81a33d5e68494ffb0c01886"

finish() { echo; read -r -p "Press Return to close this window. " _; exit "$1"; }
fail() { echo; echo "Not installed: $1"; finish 1; }

echo "Installing $NAME..."
[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = "1" ] || fail "this version needs an Apple silicon Mac (M1 or newer)."
[ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || fail "this version needs macOS 13 or later."

# Look next to this installer first, then in Downloads.
HERE="$(cd "$(dirname "$0")" && pwd)"
PARTS=""
for folder in "$HERE" "$HOME/Downloads"; do
  if [ -f "$folder/${PREFIX}1" ]; then PARTS="$folder"; break; fi
done
[ -n "$PARTS" ] || fail "could not find ${PREFIX}1. Put all five parts in your Downloads folder."
for n in 1 2 3 4 5; do
  [ -f "$PARTS/$PREFIX$n" ] || fail "${PREFIX}$n is missing from $PARTS."
done

pgrep -f "$NAME.app/Contents/MacOS" >/dev/null && fail "$NAME is open. Quit it with Command+Q, then run this again."

WORK="$(mktemp -d)" || fail "could not create a temporary folder."
trap 'rm -rf "$WORK"' EXIT

echo "Joining and checking the download..."
cat "$PARTS/$PREFIX"1 "$PARTS/$PREFIX"2 "$PARTS/$PREFIX"3 "$PARTS/$PREFIX"4 "$PARTS/$PREFIX"5 > "$WORK/app.zip" \
  || fail "could not join the parts."
[ "$(shasum -a 256 "$WORK/app.zip" | cut -d' ' -f1)" = "$EXPECTED" ] \
  || fail "a part is damaged or incomplete. Download all five parts again."
unzip -q "$WORK/app.zip" -d "$WORK/out" || fail "could not unpack the app."

DEST="/Applications"
if [ ! -w "$DEST" ]; then DEST="$HOME/Applications"; mkdir -p "$DEST"; fi
if [ -e "$DEST/$NAME.app" ]; then
  mv "$DEST/$NAME.app" "$WORK/previous.app" || fail "could not replace the old version in $DEST."
fi
if ! mv "$WORK/out/$NAME.app" "$DEST/"; then
  [ -e "$WORK/previous.app" ] && mv "$WORK/previous.app" "$DEST/$NAME.app"
  fail "could not copy the app to $DEST."
fi

echo "Installed in $DEST."
open "$DEST/$NAME.app"
finish 0
