import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android', isTV: false } }));
vi.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined }));
import peerflix from './test/fixtures/peerflix-big-buck-bunny-2026-12-26.json';
import torrentio from './test/fixtures/torrentio-big-buck-bunny-2026-12-26.json';
import { ReleaseSearch, type ReleaseTarget } from './releaseSearch';
import type { FetchJson } from './releaseSources';
import { SearchTokens, searchToken } from './searchToken';
import { DMM_ORIGIN, OFFICIAL_DMM_ORIGIN, setDmmOrigin } from './tvLink';
import type { SyncIdentity } from './sync';

const HASH = 'f181e166e440b355ce73cc8b988f47ad7e8ea6ab';
const movie: ReleaseTarget = { kind: 'movie', imdbId: 'tt1254207', title: 'Big Buck Bunny' };
const season: ReleaseTarget = { kind: 'season', imdbId: 'tt0000001', title: 'Show', season: 2, episodeCounts: { 1: 3, 2: 4 }, seasonCount: 2, anime: false };
const answer = (status: number, body: unknown = {}, headers: Record<string, string> = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: (name: string) => headers[name.toLowerCase()] ?? null }, json: async () => body });
const row = (hash: string, title: string, fileSize = 1000) => ({ hash, title, fileSize });
const nothing = async () => undefined;

/** Answers by the part of the address given; everything asked is kept. */
function server(routes: [string, (url: URL, asked: number) => ReturnType<typeof answer>][]) {
	const asked: string[] = [];
	const fetcher: FetchJson = async (url) => {
		asked.push(url);
		const route = routes.find(([part]) => url.includes(part));
		if (!route) throw new Error(`Unexpected request ${url}`);
		return route[1](new URL(url), asked.filter((other) => other.includes(route[0])).length);
	};
	return { asked, fetcher };
}
const search = (target: ReleaseTarget, fetcher: FetchJson, more: Partial<ConstructorParameters<typeof ReleaseSearch>[1]> = {}) =>
	new ReleaseSearch(target, { keys: async () => ({ rd: 'k' }), sponsor: async () => null, fetcher, sources: () => [], check: nothing, pause: 0, ...more });

let minted = 0;
beforeEach(() => {
	minted = 0;
	searchToken.forget();
	vi.spyOn(searchToken, 'get').mockImplementation(async () => [`t${++minted}`, 'h']);
});
afterEach(() => vi.restoreAllMocks());

describe('release search', () => {
	it('publishes nothing when a sort leaves the order as it was', async () => {
		const { fetcher } = server([['/api/torrents/movie', () => answer(200, { results: [row('a'.repeat(40), 'Big.Buck.Bunny.720p', 1), row('b'.repeat(40), 'Big.Buck.Bunny.1080p', 2)] })]]);
		const found = search(movie, fetcher);
		await found.start();
		found.sort = (rows) => rows.sort((a, b) => b.fileSize - a.fileSize);
		// The release page sorts again whenever the rows' track languages change, and those are read off the rows: a new list each time never settles.
		let sorts = 0;
		found.subscribe(() => ++sorts < 10 && found.resort());
		found.resort();
		expect(found.state.rows.map((r) => r.fileSize)).toEqual([2, 1]);
		expect(sorts).toBe(1);
	});

	it('lists a film once however many sources name it, under DMM\'s name', async () => {
		const { fetcher } = server([
			['/api/torrents/movie', () => answer(200, { results: [row(HASH, 'Big.Buck.Bunny.2008.2160p.x265', 7270)] })],
			['torrentio', () => answer(200, torrentio)],
			['peerflix', () => answer(200, peerflix)],
		]);
		const found = search(movie, fetcher, { sources: () => ['torrentio', 'peerflix'] });
		await found.start();
		const { rows, sources, settled } = found.state;
		expect(settled).toBe(true);
		expect(new Set(rows.map((r) => r.hash)).size).toBe(rows.length);
		expect(rows.find((r) => r.hash === HASH)?.title).toBe('Big.Buck.Bunny.2008.2160p.x265');
		expect(rows.length).toBeGreaterThan(10);
		expect(Object.values(sources).map((s) => s.status)).toEqual(['done', 'done', 'done']);
	});

	it('keeps the addons\' releases when DMM fails, and says so', async () => {
		const { fetcher } = server([['/api/torrents/movie', () => answer(500)], ['torrentio', () => answer(200, torrentio)]]);
		const found = search(movie, fetcher, { sources: () => ['torrentio'] });
		await found.start();
		expect(found.state.error).toContain('500');
		expect(found.state.rows.length).toBeGreaterThan(5);
		expect(found.state.sources.DMM.status).toBe('error');
	});

	it('reads the sponsorship again for a retry, so one taken out meanwhile is not sent', async () => {
		const sponsors: (string | undefined)[] = [];
		let sponsor: string | null = 'sponsor';
		const fetcher = (async (_url: string, init?: { headers?: Record<string, string> }) => {
			sponsors.push(init?.headers?.['x-dmm-sponsor']);
			sponsor = null;
			return sponsors.length === 1 ? answer(403) : answer(200, { results: [] });
		}) as unknown as FetchJson;
		await search(season, fetcher, { sponsor: async () => sponsor }).start();
		expect(sponsors.slice(0, 2)).toEqual(['sponsor', undefined]);
	});
	it('asks for a new token once when DMM refuses the one it holds', async () => {
		const { asked, fetcher } = server([['/api/torrents/movie', (_url, n) => (n === 1 ? answer(403) : answer(200, { results: [row(HASH, 'Big Buck Bunny 1080p')] }))]]);
		const found = search(movie, fetcher);
		await found.start();
		expect(asked.map((url) => new URL(url).searchParams.get('dmmProblemKey'))).toEqual(['t1', 't2']);
		expect(found.state.rows).toHaveLength(1);
	});

	it('tells a title being scraped from one nobody has scraped', async () => {
		for (const [status, expected] of [['processing', 'processing'], ['requested', 'loaded']] as const) {
			const { fetcher } = server([['/api/torrents/movie', () => answer(204, null, { status })]]);
			const found = search(movie, fetcher);
			await found.start();
			expect(found.state).toMatchObject({ status: expected, hasMore: false, rows: [], error: '' });
		}
	});

	it('reads further pages after what is there, without the addons', async () => {
		const { asked, fetcher } = server([
			['/api/torrents/movie', (url) => answer(200, { results: url.searchParams.get('page') === '2' ? [] : [row(`${url.searchParams.get('page')}`.repeat(40), `Big Buck Bunny ${url.searchParams.get('page')}`)] })],
			['torrentio', () => answer(200, { streams: [] })],
		]);
		const found = search(movie, fetcher, { sources: () => ['torrentio'] });
		await found.start();
		await found.more();
		expect(found.state).toMatchObject({ hasMore: true });
		await found.more();
		expect(found.state.rows).toHaveLength(2);
		expect(found.state.hasMore).toBe(false);
		expect(asked.filter((url) => url.includes('torrentio'))).toHaveLength(1);
	});

	it('pages a season by chip for a sponsor alone, and never reads a chip twice', async () => {
		const routes: Parameters<typeof server>[0] = [['/api/torrents/tv', () => answer(200, { results: [row(HASH, 'Show S02E03 1080p')] })]];
		const plain = server(routes);
		const without = search(season, plain.fetcher);
		await without.start();
		await without.pick(3);
		expect(plain.asked).toHaveLength(1);
		expect(new URL(plain.asked[0]).searchParams.has('counts')).toBe(false);

		const paid = server(routes);
		const found = search(season, paid.fetcher, { sponsor: async () => 's' });
		await found.start();
		await found.pick(3);
		await found.pick(3);
		expect(paid.asked.map((url) => new URL(url).searchParams.get('episode'))).toEqual([null, '3']);
		expect(new URL(paid.asked[1]).searchParams.get('counts')).toBe('1:3,2:4');
	});

	it('walks a season\'s episodes at an addon until two pairs are empty', async () => {
		const { asked, fetcher } = server([
			['/api/torrents/tv', () => answer(200, { results: [] })],
			['torrentio', (url) => answer(200, url.pathname.includes(':2:1.json') ? torrentio : { streams: [] })],
		]);
		const found = search(season, fetcher, { sources: () => ['torrentio'] });
		await found.start();
		expect(asked.filter((url) => url.includes('torrentio')).map((url) => /:(\d+)\.json/.exec(url)?.[1])).toEqual(['1', '2', '3', '4', '5', '6']);
		expect(found.state.sources.torrentio).toMatchObject({ status: 'done' });
	});

	it('leaves a failing addon alone after three strikes and shows it failed', async () => {
		const { asked, fetcher } = server([['/api/torrents/tv', () => answer(200, { results: [] })], ['torrentio', () => answer(503)]]);
		const found = search({ ...season, episodeCounts: { 2: 200 } }, fetcher, { sources: () => ['torrentio'] });
		await found.start();
		expect(asked.filter((url) => url.includes('torrentio')).length).toBeLessThanOrEqual(4);
		expect(found.state.sources.torrentio.status).toBe('error');
	});

	it('drops what arrives after the page is gone', async () => {
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		const found = search(movie, async () => (await held, answer(200, { results: [row(HASH, 'Big Buck Bunny 1080p')] })) as never);
		const reading = found.start();
		found.stop();
		release();
		await reading;
		expect(found.state.rows).toEqual([]);
	});

	it('marks what the checks find, sorts only once they are all in', async () => {
		const { fetcher } = server([['/api/torrents/movie', () => answer(200, { results: [row('a'.repeat(40), 'Big Buck Bunny 720p', 1), row('b'.repeat(40), 'Big Buck Bunny 1080p', 2)] })]]);
		const found = search(movie, fetcher, {
			check: async (_id, hashes, setRows) => setRows((rows) => rows.map((r) => ({ ...r, rdAvailable: r.hash === hashes[1] }))),
		});
		found.sort = (rows) => [...rows].sort((a, b) => Number(b.rdAvailable) - Number(a.rdAvailable));
		await found.start();
		expect(found.state.rows.map((r) => r.rdAvailable)).toEqual([true, false]);
	});
});

describe('search token', () => {
	const tb: SyncIdentity = { service: 'tb', apiKey: 'a' };
	const pm: SyncIdentity = { service: 'pm', apiKey: 'b' };
	const tokens = (send: ConstructorParameters<typeof SearchTokens>[0], identities: SyncIdentity[], now = () => 0) => {
		const made = new SearchTokens(send, now);
		made.identities = () => identities;
		return made;
	};

	it('mints one for many askers and reuses it for 25 minutes', async () => {
		let now = 0;
		const send = vi.fn(async () => ({ status: 200, data: { token: 'app1', hash: 'h' } }));
		const made = tokens(send, [tb], () => now);
		expect(await Promise.all([made.get(), made.get()])).toEqual([['app1', 'h'], ['app1', 'h']]);
		now = 24 * 60_000;
		await made.get();
		expect(send).toHaveBeenCalledTimes(1);
		now = 26 * 60_000;
		await made.get();
		expect(send).toHaveBeenCalledTimes(2);
	});

	it('goes on to the next login when one is refused', async () => {
		const send = vi.fn(async (identity: SyncIdentity) => (identity === tb ? { status: 401, data: { error: 'That login was refused' } } : { status: 200, data: { token: 'app2', hash: 'h' } }));
		expect(await tokens(send, [tb, pm]).get()).toEqual(['app2', 'h']);
		await expect(tokens(send, [tb]).get()).rejects.toThrow('That login was refused');
	});

	it('never hands the token of one login to the next, nor one still being asked for when the logins changed', async () => {
		let logins: SyncIdentity[] = [tb];
		const answers: (() => void)[] = [];
		const send = vi.fn((identity: SyncIdentity) => new Promise<{ status: number; data: { token: string; hash: string } }>((resolve) => answers.push(() => resolve({ status: 200, data: { token: `for-${identity.service}`, hash: 'h' } }))));
		const made = new SearchTokens(send, () => 0);
		made.identities = () => logins;
		const first = made.get();
		answers.shift()!();
		expect(await first).toEqual(['for-tb', 'h']);
		logins = [];
		await expect(made.get()).rejects.toThrow('Sign in');
		logins = [pm];
		const late = made.get();
		logins = [tb, pm];
		const next = made.get();
		// The answer for the logins that are gone comes last, and must not replace the newer one.
		answers.pop()!();
		expect(await next).toEqual(['for-tb', 'h']);
		answers.shift()!();
		expect(await late).toEqual(['for-tb', 'h']);
		expect(await made.get()).toEqual(['for-tb', 'h']);
		expect(send).toHaveBeenCalledTimes(3);
	});

	it('tries no login further once the logins or the server changed', async () => {
		let logins: SyncIdentity[] = [tb, pm];
		const asked: string[] = [];
		const send = vi.fn(async (identity: SyncIdentity) => {
			asked.push(`${DMM_ORIGIN} ${identity.service}`);
			await Promise.resolve();
			if (asked.length === 1) setDmmOrigin('http://192.168.1.5:3000');
			if (asked.length === 2) logins = [];
			return { status: 401, data: null };
		});
		const made = new SearchTokens(send, () => 0);
		made.identities = () => logins;
		try {
			await expect(made.get()).rejects.toThrow('Sign in');
			expect(asked).toEqual([`${OFFICIAL_DMM_ORIGIN} tb`, 'http://192.168.1.5:3000 tb']);
		} finally {
			setDmmOrigin(OFFICIAL_DMM_ORIGIN);
		}
	});

	it('says so when the server has no search for apps, without trying every login there', async () => {
		const send = vi.fn(async () => ({ status: 405, data: null }));
		await expect(tokens(send, [tb, pm]).get()).rejects.toMatchObject({ name: 'SearchUnavailable' });
		expect(send).toHaveBeenCalledTimes(1);
	});
});

it('puts a release a service just confirmed among the cached ones', async () => {
	const { fetcher } = server([['/api/torrents/movie', () => answer(200, { results: [row('a'.repeat(40), 'Big', 9000), row('b'.repeat(40), 'Small', 10)] })]]);
	const found = search(movie, fetcher);
	found.sort = (rows) => [...rows].sort((a, b) => Number(b.rdAvailable) - Number(a.rdAvailable) || b.fileSize - a.fileSize);
	await found.start();
	expect(found.state.rows.map((r) => r.title)).toEqual(['Big', 'Small']);
	found.mark('b'.repeat(40), 'rd', true);
	expect(found.state.rows.map((r) => [r.title, r.rdAvailable])).toEqual([['Small', true], ['Big', false]]);
});

it('calls the platform fetch on its own, which a browser refuses as anyone\'s method', async () => {
	const receivers: unknown[] = [];
	vi.stubGlobal('fetch', function (this: unknown) {
		receivers.push(this);
		return Promise.resolve(new Response('{"results":[]}', { status: 200 }));
	});
	try {
		const search = new ReleaseSearch({ kind: 'movie', imdbId: 'tt1254207', title: 'Big Buck Bunny' }, { keys: async () => ({}), sponsor: async () => null, sources: () => [], pause: 0 });
		await search.start(null);
		search.stop();
	} finally {
		vi.unstubAllGlobals();
	}
	expect(receivers.length).toBeGreaterThan(0);
	expect(receivers.every((receiver) => receiver === undefined)).toBe(true);
});

describe('what is learned of a row', () => {
	it('asks once for the copies transfers left on Real-Debrid, also with Real-Debrid alone, and not without it', async () => {
		const other = 'b'.repeat(40);
		const routes: Parameters<typeof server>[0] = [['/api/torrents/movie', () => answer(200, { results: [row(HASH, 'Big Buck Bunny 1080p'), row(other, 'Big Buck Bunny 720p')] })]];
		const asked: string[][] = [];
		const transferred = async (hashes: readonly string[]) => (asked.push([...hashes]), new Map([[HASH, 'c'.repeat(40)]]));
		const found = search(movie, server(routes).fetcher, { keys: async () => ({ rd: 'k' }), transferred });
		await found.start();
		expect(asked).toEqual([[HASH, other]]);
		expect(found.state.rows.find((r) => r.hash === HASH)).toMatchObject({ tbTransferred: true, tbTransferredHash: 'c'.repeat(40) });
		expect(found.state.rows.find((r) => r.hash === other)?.tbTransferred).toBeUndefined();
		await search(movie, server(routes).fetcher, { keys: async () => ({ tb: 'k', ad: 'k' }), transferred }).start();
		expect(asked).toHaveLength(1);
		const failing = search(movie, server(routes).fetcher, { keys: async () => ({ rd: 'k', tb: 'k' }), transferred: async () => { throw new Error('down'); } });
		await failing.start();
		expect(failing.state.settled).toBe(true);
	});

	it('dates a check\'s answer, and leaves the other rows untouched by a note', async () => {
		const { fetcher } = server([['/api/torrents/movie', () => answer(200, { results: [row(HASH, 'Big Buck Bunny 1080p'), row('b'.repeat(40), 'Big Buck Bunny 720p')] })]]);
		const found = search(movie, fetcher);
		await found.start();
		found.mark(HASH, 'rd', false);
		const [first, second] = found.state.rows;
		expect(first.cacheChecks?.rd).toMatchObject({ state: 'miss', at: expect.any(Number) });
		found.note(new Map([[HASH, { trackerStats: { seeders: 1, leechers: 0, downloads: 0, hasActivity: false } }]]));
		expect(found.state.rows[0].trackerStats?.seeders).toBe(1);
		expect(found.state.rows[1]).toBe(second);
	});

	it('asks DMM for a show\'s specials as season 0', async () => {
		const { asked, fetcher } = server([['/api/torrents/tv', () => answer(200, { results: [] })]]);
		await search({ ...season, season: 0 }, fetcher).start();
		expect(new URL(asked[0]).searchParams.get('seasonNum')).toBe('0');
	});
});
