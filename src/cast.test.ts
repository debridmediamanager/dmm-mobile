import { describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));
import { canCastItem, castEasynews, castFile, castItem, castRelease, castSettings, deleteCastLink, easynewsLogin, enrolCast, episodesToCast, fetchCastLinks, filterCastLinks, installLinks, NeedsTitle, openInStremio, updateCast, type CastLogin, type CastSettings } from './cast';
import { accountOf, castLogin, CastStore, pushCastSettings } from './castStore';
import type { Http } from './dmmCall';
import type { LibraryItem } from './model';

const HASH = 'a'.repeat(40);
const login: CastLogin = { token: 'key', label: 'someone' };
const settings: CastSettings = { movieMaxSize: 0, episodeMaxSize: 0, otherStreamsLimit: 5, hideCastOption: false };
function server(...answers: [unknown, number?][]) {
	const calls: { path: string; method?: string; body: Record<string, unknown> | null; headers: Record<string, string> }[] = [];
	const fetcher: Http = async (url, init) => {
		calls.push({ path: url.replace('https://debridmediamanager.com', ''), method: init?.method, body: init?.body ? JSON.parse(init.body) : null, headers: init?.headers ?? {} });
		const [data, status = 200] = answers.shift() ?? [{}, 500];
		return { status, json: async () => data };
	};
	return { calls, fetcher };
}
const item = (over: Partial<LibraryItem>): LibraryItem => ({ id: `rd:ABC`, provider: 'rd', hash: HASH, filename: 'Sintel.2010.mkv', status: 'finished', ...over }) as LibraryItem;

describe('the DMM Cast addon', () => {
	it('sets up an account and takes its token from where DMM gives it', async () => {
		const rd = server([{}], [{ id: 'ABCDEFGHIJKL' }]);
		expect(await enrolCast('rd', { ...login, refresh: 'r', clientId: 'c', clientSecret: 's' }, settings, 'sponsor', rd.fetcher)).toBe('ABCDEFGHIJKL');
		expect(rd.calls[0]).toMatchObject({ path: '/api/stremio/cast/saveProfile', method: 'POST', body: { clientId: 'c', clientSecret: 's', refreshToken: 'r', otherStreamsLimit: 5 } });
		expect(rd.calls[0].headers['x-dmm-sponsor']).toBe('sponsor');
		expect(rd.calls[1]).toMatchObject({ path: '/api/stremio/id', headers: { authorization: 'Bearer key' } });
		const pm = server([{ profile: { userId: 'PREMIUMIZEID' } }]);
		expect(await enrolCast('pm', login, settings, null, pm.fetcher)).toBe('PREMIUMIZEID');
		expect(pm.calls).toHaveLength(1);
		await expect(enrolCast('pm', login, settings, null, server([{ profile: { userId: 'ABCDE' } }]).fetcher)).rejects.toThrow('no address');
	});

	it('sends hide4k only once it was set', () => {
		const prefs = (hide4k: string) => ({ get: (name: string) => (name === 'hide4k:rd' ? hide4k : '3'), on: () => true });
		expect(castSettings('rd', prefs(''))).not.toHaveProperty('hide4k');
		expect(castSettings('rd', prefs('false')).hide4k).toBe(false);
	});

	it('creates a profile again when DMM no longer has it, but not when it is only busy', async () => {
		const gone = server([{ error: 'Profile not found' }, 404], [{ profile: { userId: 'NEWTOKENNEW' } }]);
		expect(await updateCast('ad', login, 'OLDTOKENOLD', settings, null, gone.fetcher)).toBe('NEWTOKENNEW');
		expect(gone.calls[0].body).toMatchObject({ castToken: 'OLDTOKENOLD' });
		const busy = server([{}, 429]);
		await expect(updateCast('ad', login, 'OLDTOKENOLD', settings, null, busy.fetcher)).rejects.toThrow('Too many requests');
		expect(busy.calls).toHaveLength(1);
	});

	it('writes the addresses Stremio opens', () => {
		expect(installLinks('tb', 'TOKEN')).toEqual({ manifest: 'https://debridmediamanager.com/api/stremio-tb/TOKEN/manifest.json', app: 'stremio://debridmediamanager.com/api/stremio-tb/TOKEN/manifest.json', web: 'https://web.stremio.com/#/addons?addon=https%3A%2F%2Fdebridmediamanager.com%2Fapi%2Fstremio-tb%2FTOKEN%2Fmanifest.json' });
		expect(installLinks('rd', 'TOKEN', false).manifest).toBe('https://debridmediamanager.com/api/stremio/TOKEN/no-catalog/manifest.json');
	});
});

describe('cast links', () => {
	const rows = [
		{ imdbId: 'tt2:1:10', url: 'https://x/a/Show.S01E10.mkv', hash: 'h1', size: 700, updatedAt: '2026-12-01' },
		{ imdbId: 'tt2:1:2', url: 'https://x/a/Show%20S01E02.mkv?t=1', hash: 'h2', size: 700, updatedAt: '2026-12-01' },
		{ imdbId: 'tt1', url: 'https://x/a/Film%zz.mkv', hash: 'h3', size: 9000, updatedAt: '2026-12-20' },
		{ url: 'https://x/lost.mkv' },
	];
	it('groups them by title, episodes in order, newest title first', async () => {
		const { calls, fetcher } = server([rows]);
		const titles = await fetchCastLinks('rd', login, fetcher);
		expect(calls[0]).toMatchObject({ path: '/api/stremio/links', headers: { authorization: 'Bearer key' } });
		expect(titles.map(({ imdbId, kind, links }) => [imdbId, kind, links.map(({ name }) => name)])).toEqual([['tt1', 'movie', ['Film%zz.mkv']], ['tt2', 'tv', ['Show S01E02.mkv', 'Show.S01E10.mkv']]]);
		expect(filterCastLinks(titles, { tt2: 'Some Show' }, 'some').map(({ links }) => links.length)).toEqual([2]);
		expect(filterCastLinks(titles, { tt2: 'Some Show' }, 'show e10')[0].links.map(({ hash }) => hash)).toEqual(['h1']);
		expect(filterCastLinks(titles, {}, '')).toHaveLength(2);
		expect(openInStremio(titles[1].links[0])).toContain('tt2');
	});
	it('reads the other services with their key in the body, and deletes the same way', async () => {
		const { calls, fetcher } = server([{ links: rows }], [{}], [{}]);
		expect(await fetchCastLinks('oc', login, fetcher)).toHaveLength(2);
		await deleteCastLink('oc', login, { id: 'tt2:1:2', hash: 'h2' }, fetcher);
		await deleteCastLink('rd', login, { id: 'tt1', hash: 'h3' }, fetcher);
		expect(calls.map(({ method, body }) => [method, body])).toEqual([['POST', { apiKey: 'key' }], ['DELETE', { apiKey: 'key', imdbId: 'tt2:1:2', hash: 'h2' }], ['POST', { token: 'key', imdbId: 'tt1', hash: 'h3' }]]);
	});
});

describe('casting', () => {
	it('takes finished torrents only, and none of the demo library', () => {
		expect(canCastItem(item({}))).toBe(true);
		expect(canCastItem(item({ status: 'downloading' } as never))).toBe(false);
		expect(canCastItem(item({ kind: 'usenet' } as never))).toBe(false);
		expect(canCastItem(item({ hash: '' }))).toBe(false);
		expect(canCastItem(item({ demo: true } as never))).toBe(false);
	});

	it('asks for a title DMM does not know, then casts with it', async () => {
		const { calls, fetcher } = server([{ status: 'need_imdb_id', torrentInfo: { filename: 'Home video' } }], [{ redirectUrl: 'stremio://detail/movie/tt1/tt1', failedFiles: ['x'] }]);
		await expect(castItem(item({}), login, undefined, fetcher)).rejects.toBeInstanceOf(NeedsTitle);
		expect(await castItem(item({}), login, { imdbId: 'tt1' }, fetcher)).toEqual({ url: 'stremio://detail/movie/tt1/tt1', note: '1 file was not cast.' });
		expect(calls.map(({ path }) => path)).toEqual([`/api/stremio/cast/library/ABC:${HASH}`, `/api/stremio/cast/library/ABC:${HASH}?imdbId=tt1`]);
	});

	it('names each library item the way its service does', async () => {
		const paths = async (over: Partial<LibraryItem>) => {
			const { calls, fetcher } = server([{ redirectUrl: 'x' }]);
			await castItem(item(over), login, undefined, fetcher);
			return calls[0].path;
		};
		expect(await paths({ id: 'tb:w:12', provider: 'tb' })).toBe(`/api/stremio-tb/cast/library/w12:${HASH}`);
		expect(await paths({ id: 'oc:req', provider: 'oc' })).toBe(`/api/stremio-oc/cast/library/${HASH}?requestId=req`);
		expect(await paths({ id: 'dl:7', provider: 'dl' })).toBe(`/api/stremio-dl/cast/library/${HASH}?torrentId=7`);
	});

	it('casts one file, a film, and a show in batches with what was missed', async () => {
		const one = server([{ redirectUrl: 'stremio://x' }]);
		await castFile({ imdbId: 'tt1', hash: HASH, fileId: '3', kind: 'movie' }, login, one.fetcher);
		expect(one.calls[0].path).toBe(`/api/stremio/cast/tt1?hash=${HASH}&fileId=3&mediaType=movie`);
		const files = Array.from({ length: 6 }, (_, index) => ({ id: `${index}`, name: `S01E0${index}.mkv` }));
		const show = server([{ errorEpisodes: ['S01E00'] }], [{}]);
		const casted = await castRelease('rd', { imdbId: 'tt2', kind: 'tv', hash: HASH, files, season: 1, episode: 1 }, login, show.fetcher);
		expect(casted.note).toBe('Not cast: S01E00.');
		expect(show.calls.map(({ path }) => (path.match(/fileIds/g) ?? []).length)).toEqual([5, 1]);
		await expect(castRelease('rd', { imdbId: 'tt2', kind: 'tv', hash: HASH, files }, login, server([{ error: 'No' }, 500], [{ error: 'No' }, 500]).fetcher)).rejects.toThrow('No');
	});

	it('adds an AllDebrid release here and sends the place of its file among the videos', async () => {
		const row = item({ id: 'ad:55', provider: 'ad' });
		const files = [{ id: '1', name: 'x/B.S01E02.mkv', size: 3e8, link: 'l2' }, { id: '2', name: 'x/readme.txt', size: 1, link: 'l0' }, { id: '3', name: 'x/A.S01E01.mkv', size: 2e8, link: 'l1' }];
		const lists = [[], [{ ...row, status: 'downloading' }], [row]] as LibraryItem[][];
		const add = vi.fn(async () => {});
		const { calls, fetcher } = server([{}]);
		await castRelease('ad', { imdbId: 'tt2', kind: 'tv', hash: HASH, files: [{ id: '1', name: 'B.S01E02.mkv' }, { id: '9', name: 'gone.mkv' }] }, login, fetcher, { list: async () => lists.shift()!, add, files: async () => files }, async () => {});
		expect(add).toHaveBeenCalledOnce();
		expect(calls[0].body).toMatchObject({ magnetId: 55, files: [{ fileIndex: 1, filename: 'B.S01E02.mkv', link: 'l2', season: 1, episode: 2 }] });
	});

	it('casts what AllDebrid itself lists, links and all', async () => {
		const asked: string[] = [];
		const magnet = { id: 55, hash: HASH, filename: 'B', size: 5e8, status: 'Ready', statusCode: 4, uploadDate: 1 };
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			asked.push(url.split('/v4.1/')[1]);
			const data = url.endsWith('/magnet/files') ? { magnets: [{ id: '55', files: [{ n: 'B', e: [{ n: 'B.S01E02.mkv', s: 3e8, l: 'https://alldebrid.com/f/2' }, { n: 'B.S01E01.mkv', s: 2e8, l: 'https://alldebrid.com/f/1' }] }] }] } : { magnets: [magnet] };
			return new Response(JSON.stringify({ status: 'success', data }));
		}));
		try {
			const { calls, fetcher } = server([{}]);
			await castRelease('ad', { imdbId: 'tt2', kind: 'tv', hash: HASH, files: [{ id: '1', name: 'B.S01E02.mkv' }] }, login, fetcher);
			expect(calls[0].body).toMatchObject({ magnetId: 55, files: [{ fileIndex: 1, filename: 'B.S01E02.mkv', fileSize: 286, link: 'https://alldebrid.com/f/2' }] });
			expect(asked).toEqual(['magnet/status', 'magnet/files']);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('casts an Easynews result with a UTF-8 Basic credential', async () => {
		const account = easynewsLogin(' usér ', 'pä:ss');
		expect(new TextDecoder().decode(Uint8Array.from(atob(account.token), (char) => char.charCodeAt(0)))).toBe('usér:pä:ss');
		const { calls, fetcher } = server([{ key: 'tt2:3:4' }]);
		expect((await castEasynews({ imdbId: 'tt2', kind: 'tv', path: 'p', size: 1 }, account, fetcher)).url).toContain('tt2');
		expect(calls[0].path).toBe('/api/stremio-en/cast/series/tt2');
	});
});

describe('a login left while it casts', () => {
	it('is told by the login read for the cast, Easynews too', async () => {
		let same = true;
		const easynews = { username: 'me' as string | null };
		// The scope is there before the login: one left while it is read counts.
		const app = { login: async () => ((same = false), login), easynewsLogin: async () => ({ username: 'me', password: 'p' }), easynews, loginScope: () => { const then = same; return () => then && same; } };
		expect((await castLogin('rd', app))!.still!()).toBe(false);
		same = true;
		const { still } = (await castLogin('en', app))!;
		expect(still!()).toBe(true);
		easynews.username = null;
		expect(still!()).toBe(false);
	});
	it('is not sent once AllDebrid has the release', async () => {
		let same = true;
		const { calls, fetcher } = server([{}]);
		const rows = [{ ...item({ provider: 'ad', id: 'ad:7' }), status: 'downloading' }, item({ provider: 'ad', id: 'ad:7' })] as LibraryItem[];
		const ad = { list: async () => [rows.length > 1 ? rows.shift()! : rows[0]], add: async () => undefined, files: async () => [{ id: '1', name: 'Sintel.mkv', size: 1, link: 'https://alldebrid.com/f/x' }] };
		const casting = castRelease('ad', { imdbId: 'tt1', kind: 'movie', hash: HASH }, { ...login, still: () => same }, fetcher, ad, async () => void (same = false));
		await expect(casting).rejects.toThrow('server changed');
		expect(calls).toEqual([]);
	});
	it('is not sent with the settings, nor is the sponsorship token of before', async () => {
		const store = new CastStore({ read: async () => null, write: async () => undefined });
		await store.setToken('rd', login, 'RDTOKENRDTOKEN');
		const { calls, fetcher } = server([{}]);
		let same = true;
		const app = { login: async () => login, easynewsLogin: async () => null, loginScope: () => () => same };
		await expect(pushCastSettings(app, { get: () => '1', on: () => false }, async () => ((same = false), 'sponsor'), store, fetcher)).rejects.toThrow('server changed');
		expect(calls).toEqual([]);
	});
});

describe('cast tokens on the device', () => {
	const memory = (text: string | null = null) => ({ text, read: async function () { return this.text; }, write: async function (next: string) { this.text = next; } });
	it('offers a token to its own account only, across restarts, and keeps no key', async () => {
		const file = memory();
		const store = new CastStore(file);
		const pasted: CastLogin = { token: 'secret-key' };
		await store.setToken('rd', login, 'TOKEN1');
		await store.setToken('pm', pasted, 'TOKEN2');
		const again = new CastStore(file);
		expect(await again.token('rd', { ...login, token: 'renewed' })).toBe('TOKEN1');
		expect(await again.token('rd', { ...login, label: 'other' })).toBeNull();
		expect(await again.token('pm', pasted)).toBe('TOKEN2');
		expect(file.text).not.toContain('secret-key');
		expect(accountOf(pasted)).not.toContain('secret');
	});
	it('survives a broken file', async () => {
		expect(await new CastStore(memory('{broken')).services()).toEqual([]);
	});
	it('casts with the Easynews login signed in to in Accounts, and with none once signed out', async () => {
		const app = { loginScope: () => () => true, login: async () => login, easynewsLogin: async (): Promise<{ username: string; password: string } | null> => ({ username: 'u', password: 'p' }) };
		expect((await castLogin('en', app))?.label).toBe('u');
		expect(await castLogin('rd', app)).toMatchObject(login);
		expect(await castLogin('en', { ...app, easynewsLogin: async () => null })).toBeNull();
	});
	it('sends changed settings to the addons set up here, and to no signed-out account', async () => {
		const store = new CastStore(memory());
		await store.setToken('rd', login, 'RDTOKENRDTOKEN');
		await store.setToken('ad', login, 'ADTOKENADTOKEN');
		await store.setToken('pm', login, 'PMTOKENPMTOKEN');
		const app = { loginScope: () => () => true, login: async (service: string) => { if (service === 'pm') throw new Error('signed out'); return login; }, easynewsLogin: async () => null };
		const { calls, fetcher } = server([{ error: 'Busy' }, 429], [{}]);
		await expect(pushCastSettings(app, { get: () => '1', on: () => false }, async () => null, store, fetcher)).rejects.toThrow('Busy');
		expect(calls.map(({ path }) => path)).toEqual(['/api/stremio/cast/updateSizeLimits', '/api/stremio-ad/cast/updateSizeLimits']);
	});
	it('leaves nothing for the next person once signed out of everything', async () => {
		const file = memory();
		const store = new CastStore(file);
		await store.setToken('rd', login, 'RDTOKENRDTOKEN');
		await store.clear();
		expect([await store.services(), file.text]).toEqual([[], '{"tokens":{}}']);
	});
	it('sends settings one push after another, the last with the newest', async () => {
		const store = new CastStore(memory());
		await store.setToken('rd', login, 'RDTOKENRDTOKEN');
		let size = '1';
		let release = () => {};
		const sent: unknown[] = [];
		const slowFirst: Http = async (_url, init) => {
			sent.push(JSON.parse(init!.body!).movieMaxSize);
			if (sent.length === 1) await new Promise<void>((resolve) => { release = resolve; });
			return { status: 200, json: async () => ({}) };
		};
		const app = { loginScope: () => () => true, login: async () => login, easynewsLogin: async () => null };
		const prefs = { get: () => size, on: () => false };
		const first = pushCastSettings(app, prefs, async () => null, store, slowFirst);
		await vi.waitFor(() => expect(sent).toEqual([1]));
		size = '5';
		const second = pushCastSettings(app, prefs, async () => null, store, slowFirst);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(sent).toEqual([1]);
		release();
		await Promise.all([first, second]);
		expect(sent).toEqual([1, 5]);
	});
});

it('casts one file an episode, the biggest, and no subtitles', () => {
	const file = (fileId: number, filename: string, filesize: number) => ({ fileId, filename, filesize });
	expect(episodesToCast([file(1, 'Show.S01E01.mkv', 900), file(2, 'Show.S01E01.mp4', 300), file(3, 'Show.S01E02.srt', 1), file(4, 'Show.S01E02.mkv', 800), file(5, 'sample.mkv', 5)], 1)).toEqual([{ id: '1', name: 'Show.S01E01.mkv' }, { id: '4', name: 'Show.S01E02.mkv' }]);
	expect(episodesToCast(undefined, 1)).toEqual([]);
});
