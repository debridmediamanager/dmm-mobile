#!/bin/sh
# Plays the HDR clips in vlckit/check/hdr (or the clips given, name=url for a stream) with a VLCKit
# framework in a throwaway simulator, and fails unless each HDR10, HLG and Dolby Vision clip reaches
# the screen as an HDR frame and the SDR one as SDR (vlckit/check/hdr.m). Run it on each build of
# the framework, for iPhone and (TVOS=1) Apple TV; --seek also seeks each clip to 80%:
#   vlckit/check-hdr.sh vlckit/VLCKit.xcframework [--seek] [clip ...]
set -eu
export GLES_SILENCE_DEPRECATION=1
HERE=$(cd "$(dirname "$0")" && pwd)
XC=$(cd "$1" && pwd)
shift
if [ -n "${TVOS:-}" ]; then
	SDK=appletvsimulator MIN=-mtvos-simulator-version-min=18.0 DEVICE='Apple TV 4K (3rd generation)' SLICE=$(ls -d "$XC"/tvos-*-simulator)
else
	SDK=iphonesimulator MIN=-mios-simulator-version-min=18.0 DEVICE='iPhone 17 Pro' SLICE=$(ls -d "$XC"/ios-*-simulator)
fi
KIT=$(basename "$(ls -d "$SLICE"/*.framework)" .framework)
OUT=$(mktemp -d)
APP=$OUT/HDRCheck.app
mkdir -p "$APP/clips"
cp "$HERE"/check/hdr/* "$APP/clips/"
xcrun --sdk $SDK clang -fobjc-arc -arch arm64 $MIN -F "$SLICE" -framework "$KIT" -framework UIKit \
	-framework AVFoundation -framework CoreVideo -Wl,-rpath,"$SLICE" -o "$APP/HDRCheck" "$HERE/check/hdr.m"
cat > "$APP/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.debridmediamanager.hdrcheck</string>
<key>CFBundleExecutable</key><string>HDRCheck</string>
<key>CFBundleName</key><string>HDRCheck</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict>
<key>UILaunchScreen</key><dict/>
<key>UIApplicationSceneManifest</key><dict><key>UIApplicationSupportsMultipleScenes</key><false/></dict>
</dict></plist>
EOF
codesign --force --sign - "$APP" 2>/dev/null

SIM=$(xcrun simctl create vlckit-hdr "$DEVICE")
trap 'xcrun simctl delete "$SIM"; rm -rf "$OUT"' EXIT
xcrun simctl bootstatus "$SIM" -b >/dev/null
# A fresh simulator sometimes refuses the first install ("Failed to locate promise").
xcrun simctl install "$SIM" "$APP" 2>/dev/null || { sleep 5; xcrun simctl install "$SIM" "$APP"; }
xcrun simctl launch --console-pty --terminate-running-process "$SIM" com.debridmediamanager.hdrcheck "$@" | tr -d '\r'
REPORT="$(xcrun simctl get_app_container "$SIM" com.debridmediamanager.hdrcheck data)/Documents/hdr.txt"
[ -s "$REPORT" ] || { echo 'FAIL: no report'; exit 1; }
tail -1 "$REPORT" | grep -q '^PASS'
