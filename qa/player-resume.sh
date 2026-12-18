#!/bin/sh
# Checks that the built-in player on iPhone resumes where it is opened (qa/player-resume.tsx): clip A opened with
# `:start-time=12`, as the player screen resumes, must report 12 s or more of 20 s and play on. libVLC 4 counted time
# from the start time and dropped a seek made before its clock ran (2026-12-18). Give it an iOS simulator build of
# the app (docs/development.md):
#   qa/player-resume.sh path/to/Release-iphonesimulator/DMMMobile.app
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=$(mktemp -d)
APP="$OUT/DMMMobile.app"
cp -R "$1" "$APP"
mkdir "$APP/player-resume"
cp "$HERE"/clips/a.mkv "$APP/player-resume/"
(cd "$HERE/.." && npx expo export:embed --platform ios --dev false --bytecode --entry-file qa/player-resume.tsx \
	--bundle-output "$APP/main.jsbundle" --assets-dest "$OUT/assets" >/dev/null)
# Its own bundle, not an update from the server.
plutil -replace EXUpdatesEnabled -bool NO "$APP/Expo.plist"
codesign --force --sign - --preserve-metadata=entitlements "$APP" 2>/dev/null

SIM=$(xcrun simctl create player-resume 'iPhone 17 Pro')
trap 'xcrun simctl delete "$SIM"; rm -rf "$OUT"' EXIT
xcrun simctl bootstatus "$SIM" -b >/dev/null
xcrun simctl install "$SIM" "$APP" 2>/dev/null || { sleep 5; xcrun simctl install "$SIM" "$APP"; }
xcrun simctl launch "$SIM" com.debridmediamanager.library >/dev/null
RESULT="$(xcrun simctl get_app_container "$SIM" com.debridmediamanager.library data)/Documents/player-resume.txt"
for _ in $(seq 120); do
	[ -s "$RESULT" ] && break
	sleep 1
done
[ -s "$RESULT" ] || { echo 'FAIL: no result in 120 s'; exit 1; }
cat "$RESULT"; echo
grep -q '^PASS' "$RESULT"
