// The Apple apps declare only what they use (App Review guidelines 2.5.19 and 5.6). Two things reached build 9 that no
// code there uses:
// - expo-notifications' config plugin adds the push entitlement (aps-environment). New-episode alerts are scheduled on
//   the device, so no build receives a push;
// - app.json's .torrent document type also reached Apple TV, which has no file import (LibraryScreen).
// The Face ID text comes from expo-secure-store and is switched off in app.json (faceIDPermission: false).
const { withEntitlementsPlist } = require('expo/config-plugins');

function stripPushEntitlement(entitlements) {
	delete entitlements['aps-environment'];
	return entitlements;
}

function appleInfoPlist(infoPlist, tv) {
	if (!tv) return infoPlist;
	const { CFBundleDocumentTypes: _types, UTImportedTypeDeclarations: _imported, LSSupportsOpeningDocumentsInPlace: _inPlace, ...rest } = infoPlist;
	return rest;
}

/** What @react-native-tvos/config-tv takes as a TV build. */
const isTvBuild = (env = process.env) => ['1', 'true'].includes(String(env.EXPO_TV ?? '').toLowerCase());

const withoutUnusedAppleCapabilities = (config) =>
	withEntitlementsPlist({ ...config, ios: { ...config.ios, infoPlist: appleInfoPlist(config.ios?.infoPlist ?? {}, isTvBuild()) } }, (mod) => {
		mod.modResults = stripPushEntitlement(mod.modResults);
		return mod;
	});

module.exports = withoutUnusedAppleCapabilities;
Object.assign(module.exports, { stripPushEntitlement, appleInfoPlist, isTvBuild });
