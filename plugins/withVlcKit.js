// The player's VLCKit is our own build of VideoLAN's VLCKit 4 (vlckit/build.sh, vlckit/fetch.sh), one
// framework for iPhone, iPad and Apple TV. libVLC 4 shows HDR10, HLG and Dolby Vision as HDR; VLCKit 3's
// OpenGL ES output tone-mapped them to SDR (2026-12-18).
const { withPodfile } = require('expo/config-plugins');

const POD = "  pod 'VLCKit', :path => '../vlckit'";

module.exports = function withVlcKit(config) {
	return withPodfile(config, (mod) => {
		if (!mod.modResults.contents.includes(POD)) mod.modResults.contents = mod.modResults.contents.replace(/^(\s*use_expo_modules!)$/m, `$1\n${POD}`);
		return mod;
	});
};
