import { describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));
import { WebPrefs } from './webPrefs';
import { SponsorAccount, type SponsorSend } from './sponsor';

const memory = () => {
	let text: string | null = null;
	return { read: async () => text, write: async (next: string) => void (text = next) };
};
// As DMM web's Settings leaves them in localStorage: raw, a few JSON-quoted.
const WEB = { 'settings:onlyTrustedTorrents': 'true', 'settings:movieMaxSize': '"30"', 'settings:episodeMaxSize': '3', 'settings:defaultTorrentsFilter': '1080p' };

describe('DMM web settings in the app', () => {
	it('reads raw booleans, numbers, words and quoted values, with DMM web defaults for the rest', async () => {
		const prefs = new WebPrefs(memory());
		await prefs.adopt(WEB);
		expect(prefs.on('onlyTrustedTorrents')).toBe(true);
		expect(['movieMaxSize', 'episodeMaxSize', 'defaultTorrentsFilter', 'enableTorrentio'].map((name) => prefs.get(name as 'movieMaxSize'))).toEqual(['30', '3', '1080p', 'true']);
		expect(prefs.pending()).toEqual({});
	});

	it('writes only what changed here, so a newer choice made on DMM web is never put back', async () => {
		const prefs = new WebPrefs(memory());
		await prefs.adopt(WEB);
		await prefs.set('defaultTorrentsFilter', '');
		await prefs.adopt({ ...WEB, 'settings:movieMaxSize': '5' });
		expect(prefs.get('movieMaxSize')).toBe('5');
		expect(prefs.pending()).toEqual({ 'settings:defaultTorrentsFilter': '' });
		await prefs.saved(prefs.pending());
		await prefs.adopt({ ...WEB, 'settings:defaultTorrentsFilter': '' });
		expect([prefs.get('defaultTorrentsFilter'), prefs.pending()]).toEqual(['', {}]);
	});

	it('lists every setting that was ever set, for a TV linked from here', async () => {
		const prefs = new WebPrefs(memory());
		await prefs.adopt(WEB);
		await prefs.set('hide4k:tb', 'true');
		expect(prefs.get('hide4k:rd')).toBe('');
		expect(prefs.state()).toEqual({ 'settings:onlyTrustedTorrents': 'true', 'settings:movieMaxSize': '30', 'settings:episodeMaxSize': '3', 'settings:defaultTorrentsFilter': '1080p', 'settings:hide4k:tb': 'true' });
	});

	it('keeps a change made while a save was on its way, over a restart too', async () => {
		const store = memory();
		const prefs = new WebPrefs(store);
		await prefs.set('movieMaxSize', '5');
		const sent = prefs.pending();
		await prefs.set('movieMaxSize', '15');
		await prefs.saved(sent);
		const restarted = new WebPrefs(store);
		await restarted.adopt(WEB);
		expect(restarted.get('movieMaxSize')).toBe('15');
	});
});

describe('the sponsorship key', () => {
	const setup = (answers: (path: string) => { status: number; data: any } | Error) => {
		let now = 1_000_000_000_000;
		const calls: string[] = [];
		const send: SponsorSend = async (path) => {
			calls.push(path);
			const answer = answers(path);
			if (answer instanceof Error) throw answer;
			return answer;
		};
		const changed = vi.fn();
		return { account: new SponsorAccount(changed, send, memory(), () => now), calls, changed, pass: (ms: number) => void (now += ms) };
	};
	const good = { status: 200, data: { isSponsor: true, token: 'TOKEN', expiresIn: 7 * 86400 } };

	it('keeps a key only once DMM accepts it, and saves it in DMM web formats', async () => {
		let answer: any = { status: 404, data: { isSponsor: false, error: 'Unknown API key' } };
		const { account, changed } = setup(() => answer);
		await expect(account.link('nope')).rejects.toThrow('Unknown API key');
		expect(account.state()).toEqual({});
		answer = good;
		await account.link(' KEY ');
		expect(changed).toHaveBeenCalledTimes(1);
		expect(account.state()).toEqual({ 'dmm:apiKey': '"KEY"', 'dmm:sponsorToken': JSON.stringify({ value: 'TOKEN', expiry: 1_000_000_000_000 + 7 * 86400_000 }) });
	});

	it('renews once in the last day, and keeps a valid token while DMM is unreachable', async () => {
		let answer: any = good;
		const { account, calls, pass } = setup(() => answer);
		await account.link('KEY');
		await account.token();
		expect(calls).toHaveLength(1);
		pass(6.5 * 86400_000);
		answer = new Error('offline');
		expect(await account.token()).toBe('TOKEN');
		answer = { status: 200, data: { ...good.data, token: 'NEWER' } };
		expect(await Promise.all([account.token(), account.token()])).toEqual(['NEWER', 'NEWER']);
		expect(calls).toHaveLength(3);
	});

	it('stops when the sponsorship lapsed, and does not take back a key disconnected here', async () => {
		let answer: any = good;
		const { account, pass } = setup(() => answer);
		await account.adopt({ 'dmm:apiKey': '"KEY"' });
		expect(await account.token()).toBe('TOKEN');
		pass(8 * 86400_000);
		answer = { status: 200, data: { isSponsor: false, error: 'lapsed' } };
		expect([await account.token(), account.active, account.apiKey]).toEqual([null, false, 'KEY']);
		await account.disconnect();
		await account.adopt({ 'dmm:apiKey': '"KEY"' });
		expect([account.apiKey, account.removed]).toEqual([null, true]);
	});
});
