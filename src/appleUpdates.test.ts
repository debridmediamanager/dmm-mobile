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

describe('the embedded app config on Apple builds', () => {
	const plugin = require('../plugins/withoutAppleUpdates.js') as {
		withoutUpdatesConfig: (config: Record<string, unknown>, env: Record<string, string | undefined>) => Record<string, unknown>;
		markAppleBuild: (contents: string) => string;
		MARKER: string;
	};
	const config = { name: 'DMM Mobile', version: '1.3.0', updates: { url: 'https://ota.debridmediamanager.com/manifest' } };

	it('drops updates, and so the update URL, when the Xcode build marks itself as Apple', () => {
		expect(plugin.withoutUpdatesConfig(config, { DMM_APPLE_BUILD: '1' })).toEqual({ name: 'DMM Mobile', version: '1.3.0' });
	});

	it('keeps updates everywhere else, Android and expo export included', () => {
		expect(plugin.withoutUpdatesConfig(config, {})).toEqual(config);
	});

	it('marks .xcode.env once', () => {
		const once = plugin.markAppleBuild('export NODE_BINARY=$(command -v node)\n');
		expect(once).toContain(plugin.MARKER);
		expect(plugin.markAppleBuild(once)).toBe(once);
	});
});

describe('bundled sources', () => {
	it('never import app.json, which carries the update URL into the bundle', () => {
		const { readdirSync } = require('node:fs') as typeof import('node:fs');
		const root = new URL('.', import.meta.url);
		const files = (readdirSync(root, { recursive: true }) as string[]).filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));
		const hits = files.filter((file) => /from '(\.\.\/)+app\.json'/.test(readFileSync(new URL(file, root), 'utf8')));
		expect(files.length).toBeGreaterThan(20);
		expect(hits).toEqual([]);
	});
});

describe("Expo's own config, as expo-constants embeds it", () => {
	// getAppConfig.js calls getConfig(projectRoot, { isPublicConfig: true }); this runs the real plugin chain from app.json.
	const { getConfig } = require('expo/config') as typeof import('expo/config');
	const root = new URL('..', import.meta.url).pathname;
	const publicConfig = (apple: boolean) => {
		const saved = process.env.DMM_APPLE_BUILD;
		if (apple) process.env.DMM_APPLE_BUILD = '1';
		else delete process.env.DMM_APPLE_BUILD;
		try {
			return getConfig(root, { isPublicConfig: true, skipSDKVersionRequirement: true }).exp as unknown as Record<string, unknown>;
		} finally {
			if (saved === undefined) delete process.env.DMM_APPLE_BUILD;
			else process.env.DMM_APPLE_BUILD = saved;
		}
	};

	it('has no updates and no update URL in an Apple Xcode build', () => {
		const exp = publicConfig(true);
		expect(exp.updates).toBeUndefined();
		expect(JSON.stringify(exp)).not.toContain('ota.debridmediamanager.com');
		expect(exp.version).toBe(JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8')).expo.version);
	});

	it('keeps updates for Android', () => {
		expect(publicConfig(false).updates).toMatchObject({ url: 'https://ota.debridmediamanager.com/manifest', checkAutomatically: 'NEVER' });
	});
});
