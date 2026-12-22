// iPhone, iPad and Apple TV take no over-the-air updates (docs/releasing.md, App Review guidelines 2.5.19 and 5.6).
// package.json keeps the expo-updates module out of their builds (expo.autolinking.ios.exclude). Two copies of its
// settings, the update URL included, still reached the Apple binary through build 9's first export:
// - expo-updates' config plugin writes EXUpdates* keys into Expo.plist, which this removes again;
// - expo-constants embeds the whole public app config as EXConstants.bundle/app.config, `updates` included. Its Xcode
//   script phase sources ios/.xcode.env, so prebuild exports DMM_APPLE_BUILD=1 there and this plugin drops `updates`
//   from the config whenever that variable is set. Android builds never set it and keep both. `expo run:ios
//   --unstable-rebundle` runs that script without .xcode.env and keeps `updates`: never ship from it.
const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod, withExpoPlist } = require('expo/config-plugins');

const MARKER = 'export DMM_APPLE_BUILD=1';

function stripUpdateKeys(plist) {
	for (const key of Object.keys(plist)) if (key.startsWith('EXUpdates')) delete plist[key];
	return plist;
}

function withoutUpdatesConfig(config, env = process.env) {
	if (env.DMM_APPLE_BUILD !== '1') return config;
	const { updates: _updates, ...rest } = config;
	return rest;
}

function markAppleBuild(contents) {
	return contents.includes(MARKER) ? contents : `${contents.replace(/\n*$/, '\n')}\n# Apple builds have no over-the-air updates (plugins/withoutAppleUpdates.js).\n${MARKER}\n`;
}

const withoutAppleUpdates = (config) => {
	config = withoutUpdatesConfig(config);
	config = withExpoPlist(config, (mod) => {
		mod.modResults = stripUpdateKeys(mod.modResults);
		return mod;
	});
	return withDangerousMod(config, [
		'ios',
		(mod) => {
			const file = path.join(mod.modRequest.platformProjectRoot, '.xcode.env');
			fs.writeFileSync(file, markAppleBuild(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''));
			return mod;
		},
	]);
};

module.exports = withoutAppleUpdates;
Object.assign(module.exports, { stripUpdateKeys, withoutUpdatesConfig, markAppleBuild, MARKER });
