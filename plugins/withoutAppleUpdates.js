// iPhone, iPad and Apple TV take no over-the-air updates (docs/releasing.md, App Review guidelines 2.5.19 and 5.6).
// package.json keeps the expo-updates module out of their builds (expo.autolinking.ios.exclude). expo-updates' config
// plugin still writes its EXUpdates* keys, update URL included, into Expo.plist, so this removes them again: the Apple
// binary then names no update server. Android keeps both.
const { withExpoPlist } = require('expo/config-plugins');

function stripUpdateKeys(plist) {
	for (const key of Object.keys(plist)) if (key.startsWith('EXUpdates')) delete plist[key];
	return plist;
}

const withoutAppleUpdates = (config) =>
	withExpoPlist(config, (mod) => {
		mod.modResults = stripUpdateKeys(mod.modResults);
		return mod;
	});

module.exports = withoutAppleUpdates;
module.exports.stripUpdateKeys = stripUpdateKeys;
