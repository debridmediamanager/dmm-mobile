#!/bin/sh
# Checks the events the player screen relies on from the built-in player on iPhone (qa/player-events.tsx): Playing,
# a duration, the audio tracks with their "Disable" entry and the selected one, a seek near the end, and End. VLCKit 4
# reports the end as a stop and lists tracks differently from VLCKit 3, which the screen was written against
# (2026-12-18). Give it an iOS simulator build of the app (docs/development.md); it runs a copy with
# qa/player-events.tsx as its JavaScript in a throwaway simulator:
#   qa/player-events.sh path/to/Release-iphonesimulator/DMMMobile.app
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=$(mktemp -d)
APP="$OUT/DMMMobile.app"
cp -R "$1" "$APP"
mkdir "$APP/player-events"
cp "$HERE"/clips/a.mkv "$APP/player-events/"
(cd "$HERE/.." && npx expo export:embed --platform ios --dev false --bytecode --entry-file qa/player-events.tsx \
	--bundle-output "$APP/main.jsbundle" --assets-dest "$OUT/assets" >/dev/null)
# Its own bundle, not an update from the server.
plutil -replace EXUpdatesEnabled -bool NO "$APP/Expo.plist"
codesign --force --sign - --preserve-metadata=entitlements "$APP" 2>/dev/null

SIM=$(xcrun simctl create player-events 'iPhone 17 Pro')
trap 'xcrun simctl delete "$SIM"; rm -rf "$OUT"' EXIT
xcrun simctl bootstatus "$SIM" -b >/dev/null
xcrun simctl install "$SIM" "$APP"
xcrun simctl launch "$SIM" com.debridmediamanager.library >/dev/null
RESULT="$(xcrun simctl get_app_container "$SIM" com.debridmediamanager.library data)/Documents/player-events.txt"
for _ in $(seq 120); do
	[ -s "$RESULT" ] && break
	sleep 1
done
[ -s "$RESULT" ] || { echo 'FAIL: no result in 120 s'; exit 1; }
cat "$RESULT"; echo
grep -q '^PASS' "$RESULT"
