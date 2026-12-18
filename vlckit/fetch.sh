#!/bin/sh
# Downloads the VLCKit framework vlckit/build.sh made from this repository's public GitHub release,
# checks it against the build's sum and unpacks it into vlckit/, where the pod takes it from. Run it
# before `expo prebuild -p ios`.
set -eu
cd "$(dirname "$0")"
curl -fL --retry 3 -o VLCKit-4.0.0-b1.tar.xz \
	https://github.com/debridmediamanager/dmm-mobile/releases/download/vlckit-4.0.0-b1/VLCKit-4.0.0-b1.tar.xz
shasum -a 256 -c <<'SUMS'
b04357c58f673f48ca7dee6d3280856e489c3db45ca6610ab003965e50b7bb60  VLCKit-4.0.0-b1.tar.xz
SUMS
rm -rf VLCKit.xcframework
tar -xJf VLCKit-4.0.0-b1.tar.xz
rm VLCKit-4.0.0-b1.tar.xz
