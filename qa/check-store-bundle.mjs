import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

// Check the actual production export (Hermes bytecode), including modules behind unreachable UI.
const [, , directory, platform] = process.argv;
assert.ok(directory && ['ios', 'android'].includes(platform), 'Expected an Expo export directory and ios or android');
const metadata = JSON.parse(readFileSync(join(directory, 'metadata.json'), 'utf8'));
const bundle = readFileSync(join(directory, metadata.fileMetadata[platform].bundle));
for (const marker of ['Try the demo library', '/api/browser-state', 'Search titles']) {
	assert.ok(bundle.includes(marker), `Missing shared library feature: ${marker}`);
}
const discovery = ['/api/info/trakt?browse=', '/api/trakt/search', '/api/search/anime', '/api/handoff', 'Open on DMM', '/api/transfers', '/api/requests', '/api/wanted', '/api/debrid-uploader', '/api/torrents/stats/bulk', 'anidb.net', 'Quality releases', 'Send to Real-Debrid', '/api/sponsor/link', '/api/easynews/search', 'Add another account', '/api/hashlists/names', '/api/books/search', '/api/music/', '/api/torrents/tv-seasons', '/api/nzb2rd', '/api/stremio', 'confirmOtherNetwork', '/api/report', '/api/availability/remove', 'Find releases', 'Watch trailer', 'Cast to Stremio', 'enableTorrentio', 'enablePeerflix', 'enableMediaFusion'];
const present = discovery.filter((marker) => bundle.includes(marker));
assert.deepEqual(present, platform === 'ios' ? [] : discovery, `Unexpected DMM discovery features in ${platform} export`);
// No over-the-air updates on iPhone, iPad and Apple TV (App Review 2.5.19 and 5.6, docs/releasing.md): neither the
// updater's JavaScript (expo-updates' own error codes) nor its Settings rows ship there. Android keeps both. The optional
// requireOptionalNativeModule('ExpoUpdates') lookups in expo-asset and expo-constants stay: they find nothing on Apple.
const updater = ['Get fixes automatically', 'An update is ready', 'dmm.updates.auto', 'checkForUpdateAsync', 'ERR_UPDATES_DISABLED'];
const updaterPresent = updater.filter((marker) => bundle.includes(marker));
assert.deepEqual(updaterPresent, platform === 'ios' ? [] : updater, `Unexpected over-the-air updater in ${platform} export`);
// Nor the update server's address, which an import of app.json once carried into every bundle (src/simkl.ts).
if (platform === 'ios') assert.ok(!bundle.includes('ota.debridmediamanager.com'), 'The Apple export names the update server');
// Builtins Hermes lacks on a device (probed on Android, 2026-12-26). Node and browsers have them, so no unit test notices:
// a call throws "undefined is not a function" on the phone alone. src/polyfills.ts adds toSorted. Needs --no-bytecode.
if (/\.js$/.test(metadata.fileMetadata[platform].bundle)) {
	const missing = ['Array.fromAsync(', '.subtle.', 'new Intl.Segmenter', 'new Intl.DisplayNames', 'new Intl.RelativeTimeFormat', 'new Intl.ListFormat', 'new Intl.PluralRules', '.toBase64(', 'Uint8Array.fromBase64', 'new DecompressionStream'];
	assert.deepEqual(missing.filter((call) => bundle.includes(call)), [], 'Calls a builtin Hermes lacks');
	if (bundle.includes('.toSorted(')) assert.ok(bundle.includes("'toSorted'"), 'toSorted is called without its polyfill');
}
