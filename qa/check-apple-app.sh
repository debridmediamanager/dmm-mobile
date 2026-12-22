#!/bin/sh
# Checks a signed iPhone/iPad or Apple TV .ipa for the over-the-air updater (docs/store/release.md, guideline 5.6).
# Usage: qa/check-apple-app.sh build/ios/DMMMobile.ipa
set -eu
ipa="$1"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
unzip -q "$ipa" -d "$dir"
app=$(ls -d "$dir"/Payload/*.app)
fail() { echo "FAIL $ipa: $*" >&2; exit 1; }
if grep -r -l -a 'ota.debridmediamanager.com' "$app" >/dev/null; then fail "names the update server: $(grep -r -l -a 'ota.debridmediamanager.com' "$app" | sed "s|$app/||" | tr '\n' ' ')"; fi
plutil -convert json -o - "$app/Expo.plist" | grep -q 'EXUpdates' && fail 'Expo.plist has EXUpdates keys'
python3 -I -c 'import json,sys; sys.exit("updates" in json.load(open(sys.argv[1])))' "$app/EXConstants.bundle/app.config" || fail 'EXConstants app.config has updates'
[ -e "$app/EXUpdates.bundle" ] && fail 'EXUpdates.bundle is in the app'
grep -q -a 'Get fixes automatically' "$app/main.jsbundle" && fail 'the bundle has the Get fixes automatically row'
grep -q -a 'Try the demo library' "$app/main.jsbundle" || fail 'the bundle lacks the demo button, so this is not the app it should be'
codesign --verify --deep --strict "$app" || fail 'signature does not verify'
echo "OK $ipa: build $(plutil -extract CFBundleVersion raw "$app/Info.plist"), no over-the-air updater"
