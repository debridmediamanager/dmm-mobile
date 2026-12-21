import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-updates', () => {
	throw new Error('updates.ios.ts must not import expo-updates: Apple builds do not link it');
});

import * as apple from './updates.ios';

const require = createRequire(import.meta.url);
const { stripUpdateKeys } = require('../plugins/withoutAppleUpdates.js') as { stripUpdateKeys: (plist: Record<string, unknown>) => Record<string, unknown> };

describe('no over-the-air updates on iPhone, iPad and Apple TV', () => {
	it('offers no fixes and never checks for one', async () => {
		expect(apple.fixesAvailable()).toBe(false);
		expect(apple.fixesOnByDefault('ios', null)).toBe(false);
		expect(await apple.autoFixesOn()).toBe(false);
		await expect(apple.fetchFixesOnStart()).resolves.toBeUndefined();
	});

	it('exports what updates.ts exports, so the platform file is a drop-in', () => {
		const shared = readFileSync(new URL('./updates.ts', import.meta.url), 'utf8');
		const names = [...shared.matchAll(/^export (?:async )?(?:const|function) (\w+)/gm)].map((match) => match[1]).sort();
		expect(Object.keys(apple).sort()).toEqual(names);
	});

	it('removes every EXUpdates key from Expo.plist, the update URL included', () => {
		// What expo-updates' config plugin wrote into build 8's Expo.plist (docs/store/release.md).
		const plist = {
			EXUpdatesCheckOnLaunch: 'NEVER',
			EXUpdatesEnabled: true,
			EXUpdatesURL: 'https://ota.debridmediamanager.com/manifest',
			EXUpdatesRuntimeVersion: '1.3.0',
			EXUpdatesCodeSigningCertificate: '-----BEGIN CERTIFICATE-----',
			EXUpdatesCodeSigningMetadata: { keyid: 'main', alg: 'rsa-v1_5-sha256' },
			EXUpdatesEnableBsdiffPatchSupport: true,
			EXUpdatesLaunchWaitMs: 0,
			Other: 'kept',
		};
		expect(stripUpdateKeys(plist)).toEqual({ Other: 'kept' });
	});

	it('keeps expo-updates out of Apple autolinking and the plist plugin in app.json', () => {
		const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
		const app = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
		expect(pkg.expo.autolinking.ios.exclude).toContain('expo-updates');
		expect(pkg.expo.autolinking.android.exclude ?? []).not.toContain('expo-updates');
		expect(app.expo.plugins).toContain('./plugins/withoutAppleUpdates');
	});
});
