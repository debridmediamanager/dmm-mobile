import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import build9 from './test/fixtures/apple-build-9-capabilities.json';

const require = createRequire(import.meta.url);
const plugin = require('../plugins/withoutUnusedAppleCapabilities.js') as {
	stripPushEntitlement: (entitlements: Record<string, unknown>) => Record<string, unknown>;
	appleInfoPlist: (infoPlist: Record<string, unknown>, tv: boolean) => Record<string, unknown>;
};

describe('Apple builds declare only what they use', () => {
	const saved = process.env.EXPO_TV;
	afterEach(() => {
		if (saved === undefined) delete process.env.EXPO_TV;
		else process.env.EXPO_TV = saved;
	});

	it('drops the push entitlement build 9 carried on both platforms', () => {
		for (const build of [build9.ios, build9.tvos]) {
			expect(build.entitlements).toHaveProperty('aps-environment');
			expect(plugin.stripPushEntitlement({ ...build.entitlements })).toEqual({ 'get-task-allow': false });
		}
	});

	it('drops the .torrent document type on Apple TV and keeps it on iPhone and iPad, which import the files', () => {
		expect(plugin.appleInfoPlist(build9.tvos.infoPlist, true)).toEqual({ CFBundleDisplayName: 'DMM Mobile', NSFaceIDUsageDescription: build9.tvos.infoPlist.NSFaceIDUsageDescription });
		expect(plugin.appleInfoPlist(build9.ios.infoPlist, false)).toEqual(build9.ios.infoPlist);
	});

	it('does so in the project app.json makes, and asks for no Face ID', () => {
		// The real plugin chain, as `expo prebuild` runs it.
		const { getConfig } = require('expo/config') as typeof import('expo/config');
		const root = new URL('..', import.meta.url).pathname;
		const read = () => getConfig(root, { skipSDKVersionRequirement: true }).exp;
		delete process.env.EXPO_TV;
		expect(read().ios?.infoPlist).toHaveProperty('CFBundleDocumentTypes');
		process.env.EXPO_TV = '1';
		expect(read().ios?.infoPlist).not.toHaveProperty('CFBundleDocumentTypes');
		expect(read().plugins).toContainEqual(['expo-secure-store', { faceIDPermission: false }]);
		expect(read().plugins).toContain('./plugins/withoutUnusedAppleCapabilities');
	});
});
