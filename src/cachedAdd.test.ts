import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));
import { mayTakeOut, moment } from './addTurns';
import { cachedAdd } from './cachedAdd';
import type { ProviderId } from './model';
import dlMiss from './test/fixtures/dl-seedbox-add-not-cached-2026-11-04.json';
import { addMagnet } from './providerApi';
import tbMiss from './test/fixtures/tb-createtorrent-not-cached-404-2026-12-12.json';

const HASH = 'a'.repeat(40);
type Row = { id: string; hash: string; ready: boolean };
type Answer = [status: number, body: unknown];

/** Real-Debrid and AllDebrid as far as an add goes; `refuse` answers a request instead of them. */
function provider(rows: Row[], cached: boolean, refuse: (path: string, asked: number) => Answer | null = () => null) {
	const calls: { path: string; token: string; body: URLSearchParams }[] = [];
	let next = 1;
	const ad = (row: Row) => ({ id: Number(row.id), hash: row.hash, filename: 'x', size: 1, status: row.ready ? 'Ready' : 'Downloading', statusCode: row.ready ? 4 : 1, uploadDate: 1 });
	const rd = (row: Row) => ({ id: row.id, hash: row.hash, filename: 'x', bytes: 1, status: row.ready ? 'downloaded' : 'downloading', progress: row.ready ? 100 : 0, files: [{ id: 1, path: '/x.mkv', bytes: 1, selected: 1 }], links: ['https://real-debrid.com/d/AAAAAAAAAAAAA'] });
	const drop = (id: string) => rows.splice(rows.findIndex((row) => row.id === id), 1);
	vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
		const path = `${init.method ?? 'GET'} ${new URL(url).pathname.replace(/^\/(rest\/1\.0|v4\.1|v1\/api|api\/v2)/, '')}`;
		const body = new URLSearchParams(String(init.body ?? ''));
		calls.push({ path, token: (init.headers as Record<string, string>).Authorization.slice(7), body });
		const answer = refuse(path, calls.filter((call) => call.path === path).length);
		const ok = (data: unknown): Answer => [200, { status: 'success', data }];
		const add = (): Row => {
			rows.push({ id: String(next++), hash: HASH, ready: cached });
			return rows[rows.length - 1];
		};
		const [status, data] = answer ?? ((): Answer => {
			if (path === 'POST /magnet/status') return ok({ magnets: rows.filter((row) => !body.get('id') || row.id === body.get('id')).map(ad) });
			if (path === 'POST /magnet/files') return ok({ magnets: [{ id: body.get('id[]'), files: [] }] });
			// AllDebrid answers a magnet it has with that one's id.
			if (path === 'POST /magnet/upload') return ok({ magnets: [((row) => ({ id: Number(row.id), hash: HASH, ready: row.ready }))(rows.find((row) => row.hash === HASH) ?? add())] });
			if (path === 'POST /magnet/delete') return drop(body.get('id')!), ok({ message: 'deleted' });
			if (path === 'GET /torrents') return [200, rows.map(rd)];
			if (path === 'POST /torrents/addMagnet') return [201, { id: add().id }];
			const [, verb, id] = /\/torrents\/(\w+)\/(\w+)/.exec(path)!;
			if (verb === 'info') return [200, rd(rows.find((row) => row.id === id)!)];
			if (verb === 'delete') return drop(id), [204, null];
			throw new Error(`Unexpected ${path}`);
		})();
		return new Response(status === 204 ? null : JSON.stringify(data), { status });
	}));
	return { rows, calls, count: (path: string) => calls.filter((call) => call.path.startsWith(path)).length };
}
const release = { provider: 'rd' as ProviderId, hash: HASH };
const nowait = async () => undefined;
const add = (id: ProviderId, keep = true) => cachedAdd({ ...release, provider: id }, 'token', { keep }, nowait);
afterEach(() => vi.unstubAllGlobals());

describe('an instant add', () => {
	it.each([true, false])('never deletes a magnet that was there before it (cached: %s)', async (ready) => {
		// Added on the web a moment ago: this device's library does not show it.
		const service = provider([{ id: '77', hash: HASH, ready }], ready);
		expect(await add('ad', false)).toBe(ready ? 'added' : 'uncached');
		expect(service.rows).toHaveLength(1);
	});

	it.each(['rd', 'ad'] as const)('takes a check out of %s again, whatever the library shows', async (id) => {
		const cached = provider([], true);
		expect(await add(id, false)).toBe('added');
		expect(cached.rows).toEqual([]);
		const uncached = provider([], false);
		expect(await add(id)).toBe('uncached');
		expect(uncached.rows).toEqual([]);
	});

	it('tells of a check that found it cached before it is taken out, since DMM looks at the torrent itself', async () => {
		const service = provider([], true);
		let there = 0;
		await cachedAdd({ provider: 'rd', hash: HASH }, 'token', { keep: false, onCached: async () => (await Promise.resolve(), void (there = service.rows.length)) }, nowait);
		expect([there, service.rows]).toEqual([1, []]);
	});

	it.each([
		['a cached-only add', () => addMagnet('ad', 'token', HASH, undefined, { cachedOnly: true })],
		['an add of a run', () => add('ad')],
	])('claims a transfer that was there for a moment only, so whoever made it leaves it: %s', async (what, press) => {
		const id = what === 'an add of a run' ? '901' : '902';
		const listedAt = moment();
		provider([{ id, hash: HASH, ready: true }], true);
		expect(mayTakeOut('ad', HASH, `ad:${id}`, listedAt)).toBe(true);
		await press();
		expect(mayTakeOut('ad', HASH, `ad:${id}`, listedAt)).toBe(false);
	});

	it('keeps what is ready', async () => {
		const service = provider([], true);
		expect(await add('rd')).toBe('added');
		expect(service.rows).toHaveLength(1);
	});

	it('takes out a torrent whose files could not be selected', async () => {
		const service = provider([], true, (path, asked) => (path.startsWith('GET /torrents/info') && asked === 1 ? [500, { error: 'internal_error' }] : null));
		expect(await add('rd')).toBe('paused');
		expect(service.rows).toEqual([]);
	});

	it('tries a refused clean-up again, and says so when it never works', async () => {
		const busy = provider([], false, (path, asked) => (path.startsWith('DELETE') && asked < 3 ? [429, { error: 'too_many_requests' }] : null));
		expect(await add('rd')).toBe('uncached');
		expect(busy.rows).toEqual([]);
		provider([], false, (path) => (path.startsWith('DELETE') ? [429, { error: 'too_many_requests' }] : null));
		await expect(add('rd')).rejects.toThrow('Remove it in your library');
	});

	it('gives the torrent time to be ready, and does not take a failed look for a miss', async () => {
		const service = provider([], true, (path, asked) => (path.startsWith('GET /torrents/info') && asked > 1 && asked < 4 ? [503, { error: 'service_unavailable' }] : null));
		expect(await add('rd')).toBe('added');
		expect(service.rows).toHaveLength(1);
		const blind = provider([], true, (path, asked) => (path.startsWith('GET /torrents/info') && asked > 1 ? [503, { error: 'service_unavailable' }] : null));
		expect(await add('rd')).toBe('paused');
		expect(blind.rows).toEqual([]);
	});

	it('stops looking at the first rate limit, and takes the release out again', async () => {
		const service = provider([], false, (path, asked) => (path.startsWith('GET /torrents/info') && asked > 2 && asked < 8 ? [429, { error: 'too_many_requests' }] : null));
		expect(await add('rd')).toBe('paused');
		expect(service.count('GET /torrents/info')).toBe(3);
		expect(service.rows).toEqual([]);
	});

	it('does two adds of one release after another, so a check cannot take out what was kept', async () => {
		const service = provider([], true);
		expect(await Promise.all([add('ad'), add('ad', false)])).toEqual(['added', 'added']);
		expect(service.rows).toHaveLength(1);
		expect(service.count('POST /magnet/upload')).toBe(1);
	});

	it('tells of a miss while the torrent is still there', async () => {
		const service = provider([], false);
		const told: unknown[] = [];
		await cachedAdd(release, 'token', { onMissed: async (id) => void told.push(id, service.rows.length) }, nowait);
		expect(told).toEqual(['rd:1', 1]);
		expect(service.rows).toEqual([]);
	});

	it('goes by the answers it got, when the last look failed', async () => {
		const service = provider([], false, (path, asked) => (path.startsWith('GET /torrents/info') && asked === 7 ? [503, { error: 'service_unavailable' }] : null));
		expect(await add('rd')).toBe('uncached');
		expect(service.rows).toEqual([]);
	});

	it('takes one look and then failures for no answer', async () => {
		const service = provider([], false, (path, asked) => (path.startsWith('GET /torrents/info') && asked > 2 ? [503, { error: 'service_unavailable' }] : null));
		expect(await add('rd')).toBe('paused');
		expect(service.rows).toEqual([]);
		const refused = provider([], false, (path, asked) => (path.startsWith('GET /torrents/info') && asked > 2 ? [401, { error: 'bad_token' }] : null));
		await expect(add('rd')).rejects.toThrow('bad_token');
		expect(refused.count('GET /torrents/info')).toBe(3);
	});

	it('watches a Premiumize add by its transfers alone', async () => {
		const old = Array.from({ length: 200 }, (_, n) => ({ id: `old${n}`, name: `x${n}`, status: 'finished' }));
		let made = false;
		const asked: string[] = [];
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			const path = new URL(url).pathname.replace('/api/', '');
			asked.push(path);
			if (path === 'transfer/create') made = true;
			const answer = { 'transfer/list': { status: 'success', transfers: [...old, ...(made ? [{ id: 'new', name: 'x', status: 'running', progress: 0.1 }] : [])] }, 'transfer/create': { status: 'success', id: 'new' }, 'folder/list': { status: 'success', content: [] }, 'item/listall': { status: 'success', files: [] }, 'transfer/delete': { status: 'success' } }[path];
			return new Response(JSON.stringify(answer ?? {}), { status: answer ? 200 : 404 });
		}));
		expect(await add('pm')).toBe('uncached');
		expect(asked.length).toBeLessThan(20);
		expect([...new Set(asked)].sort()).toEqual(['transfer/create', 'transfer/delete', 'transfer/list']);
	});

	it.each([
		['tb', { mylist: { success: true, data: [] }, createtorrent: { success: true, data: { hash: HASH, torrent_id: 1 } } }, 'tb:1'],
		['dl', { 'seedbox/list': { success: true, value: [], pagination: { next: -1 } }, 'seedbox/add': { success: true, value: { id: 'x1', downloadPercent: 100, status: 100 } } }, 'dl:x1'],
		['pm', { 'transfer/list': { status: 'success', transfers: [] }, 'folder/list': { status: 'success', content: [] }, 'item/listall': { status: 'success', files: [] }, 'transfer/create': { status: 'success', id: 't1' } }, 'pm:t:t1'],
		['oc', { 'cloud/history': [], cloud: { requestId: 'r1' } }, 'oc:r1'],
	] as const)('keeps what %s has cached, and removes nothing', async (id, answers: Record<string, unknown>, made) => {
		const asked: string[] = [];
		let added = false;
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			const path = Object.keys(answers).find((each) => new URL(url).pathname.endsWith(`/${each}`));
			asked.push(path ?? url);
			if (path === 'transfer/create' || path === 'cloud') added = true;
			// Finished: Premiumize moves it to a folder, Offcloud cannot open a single file as an archive.
			if (added && path === 'transfer/list') return new Response(JSON.stringify({ status: 'success', transfers: [{ id: 't1', name: 'x', status: 'finished', folder_id: 'f1' }] }));
			if (added && path === 'folder/list') return new Response(JSON.stringify({ status: 'success', content: [{ id: 'f1', name: 'x', type: 'folder' }] }));
			if (added && path === 'cloud/history') return new Response(JSON.stringify([{ requestId: 'r1', fileName: 'x', status: 'downloaded', originalLink: `magnet:?xt=urn:btih:${HASH}` }]));
			return path ? new Response(JSON.stringify(answers[path])) : new Response(JSON.stringify({ error: 'Bad archive' }));
		}));
		const kept: string[] = [];
		expect(await cachedAdd({ provider: id, hash: HASH }, 'token', { onCached: async (each) => void kept.push(each) }, nowait)).toBe('added');
		expect(kept).toEqual([made]);
		expect(asked.filter((each) => /delete|remove|control/.test(each))).toEqual([]);
	});

	it('calls only a miss a miss', async () => {
		const miss = (id: ProviderId, status: number, body: unknown) => {
			provider([], false, (path) => (/createtorrent|seedbox\/add|upload|addMagnet/.test(path) ? [status, body] : /mylist/.test(path) ? [200, { success: true, data: [] }] : /seedbox\/list/.test(path) ? [200, { success: true, value: [], pagination: { next: -1 } }] : null));
			return add(id);
		};
		expect(await miss('tb', tbMiss.status, tbMiss.body)).toBe('uncached');
		expect(await miss('dl', dlMiss.status, dlMiss.body)).toBe('uncached');
		expect(await miss('rd', 451, { error: 'infringing_file', error_code: 35 })).toBe('paused');
		expect(await miss('rd', 429, { error: 'too_many_requests', error_code: 34 })).toBe('paused');
		expect(await miss('tb', 429, { success: false, error: 'RATE_LIMIT_EXCEEDED', detail: '100 per 1 minute' })).toBe('paused');
		await expect(miss('ad', 200, { status: 'error', error: { code: 'AUTH_BAD_APIKEY', message: 'The auth apikey is invalid' } })).rejects.toThrow('apikey is invalid');
		await expect(miss('dl', 400, { success: false, error: 'maxTorrent' })).rejects.toThrow('maxTorrent');
		await expect(miss('tb', 403, { success: false, error: 'PLAN_RESTRICTED_FEATURE', detail: 'Not on your plan' })).rejects.toThrow('Not on your plan');
	});
});
