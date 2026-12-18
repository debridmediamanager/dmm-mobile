#!/bin/sh
# Builds VLCKit 4 (VLCKit.xcframework for iOS or tvOS) the way VideoLAN does. arm64 only (devices
# and Apple silicon simulators). libVLC 4 outputs video through AVSampleBufferDisplayLayer with the
# HDR and Dolby Vision metadata attached, so HDR10, HLG and Dolby Vision show as HDR on an HDR
# screen; libVLC 3's OpenGL ES output tone-maps everything to SDR. Its FFmpeg keeps the TrueHD
# decoder (VLCKit 3's patch 0003 is gone). Run it for ios and for tvos (each about an hour on an M3
# Pro); the second run joins both into one VLCKit.xcframework in vlckit/ and leaves the archive
# vlckit/fetch.sh downloads in vlckit/out/.
# Usage: vlckit/build.sh ios|tvos
set -eu
TAG=4.0.0-b1
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=${WORK:-$HERE/build}/$TAG-$1
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=false

[ -d "$WORK" ] || git clone --depth 1 --branch $TAG https://code.videolan.org/videolan/VLCKit.git "$WORK"
cd "$WORK"

# Host tool fixes as for VLCKit 3: native compiles use the selected Xcode's macOS SDK, and Ninja
# runs without the jobserver make 3.81 cannot read ("Could not initialize jobserver").
HOST=$WORK/host
mkdir -p "$HOST"
for cc in cc gcc clang c99 c++ g++ clang++; do
	printf '#!/bin/sh\nSDKROOT=%s exec /usr/bin/%s "$@"\n' "$(xcrun --sdk macosx --show-sdk-path)" $cc > "$HOST/$cc"
done
printf '#!/bin/sh\nunset MAKEFLAGS\nexec %s "$@"\n' "$WORK/libvlc/vlc/extras/tools/build/bin/ninja.jobserver" > "$HOST/ninja"
chmod +x "$HOST"/*
# Meson wants Python 3.10 or newer; macOS's /usr/bin/python3 is 3.9.
ln -sf "$(command -v /opt/homebrew/bin/python3 || command -v python3)" "$HOST/python3"
export VLC_PATH=$HOST
# The m4 VLC builds for itself crashes in aclocal (libtool's autoreconf) on macOS 27; autoconf takes
# Homebrew's (brew install m4) instead.
[ -x /opt/homebrew/opt/m4/bin/m4 ] && export M4=/opt/homebrew/opt/m4/bin/m4

# Simulators: arm64 only.
git checkout -q compileAndBuildVLCKit.sh
sed -i '' -e '/buildLibVLC "x86_64" "appletvsimulator"/d' -e '/buildLibVLC "x86_64" \$PLATFORM/d' \
	-e 's/architectures="x86_64 arm64"/architectures="arm64"/' \
	-e 's/^    info "Building tools"$/&; export SDKROOT=$(xcrun --sdk macosx --show-sdk-path)/' \
	-e 's|^    spopd #${VLCROOT}/extras/tools$|    unset SDKROOT; [ ! -e build/bin/ninja ] \|\| mv build/bin/ninja build/bin/ninja.jobserver\n&|' \
	compileAndBuildVLCKit.sh
./compileAndBuildVLCKit.sh -f -r $([ "$1" = tvos ] && echo -t)

# One framework for both platforms, once both are built.
BUILT=$WORK/../$TAG
mkdir -p "$BUILT"
rm -rf "$BUILT/$1"
cp -R build "$BUILT/$1"
[ -d "$BUILT/ios" ] && [ -d "$BUILT/tvos" ] || exit 0
rm -rf "$HERE/VLCKit.xcframework"
xcodebuild -create-xcframework \
	-framework "$BUILT/ios/VLCKit-iphoneos.xcarchive/Products/Library/Frameworks/VLCKit.framework" \
	-framework "$BUILT/ios/VLCKit-iphonesimulator.xcarchive/Products/Library/Frameworks/VLCKit.framework" \
	-framework "$BUILT/tvos/VLCKit-appletvos.xcarchive/Products/Library/Frameworks/VLCKit.framework" \
	-framework "$BUILT/tvos/VLCKit-appletvsimulator.xcarchive/Products/Library/Frameworks/VLCKit.framework" \
	-output "$HERE/VLCKit.xcframework"
mkdir -p "$HERE/out"
tar -C "$HERE" -cJf "$HERE/out/VLCKit-$TAG.tar.xz" VLCKit.xcframework
shasum -a 256 "$HERE/out/VLCKit-$TAG.tar.xz"
