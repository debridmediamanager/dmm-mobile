import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' }, Alert: { alert: vi.fn() } }));
vi.mock('expo-secure-store', () => ({}));
import { inTurn } from './addTurns';
import { cachedAdd } from './cachedAdd';
import { castRelease } from './cast';
import type { ProviderId } from './model';
import { addRuns } from './addRuns';
import { addMagnet, addTorrentFile, deleteLibraryItem } from './providerApi';
import { LibrarySession } from './session';
import type { CredentialStorage } from './storage';

const hash = (digit: string) => digit.repeat(40);
type Magnet = { id: number; hash: string };

/** No two tests share an id: what the app added to stay is remembered by it. */
let nextId = 100;
/** AllDebrid with an account behind each token, where nothing is ever cached. It answers a magnet it has with that one's id. */
function allDebrid(accounts: Record<string, Magnet[]>, before: (path: string, uploads: number) => unknown = () => undefined, listed: () => unknown = () => undefined, sent: Record<string, unknown> = {}, uploadedFile: () => unknown = () => undefined, deleted: () => unknown = () => undefined) {
	const calls: { path: string; token: string }[] = [];
	const ids = new Map<string, number>();
	vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
		if (url.startsWith('file:')) return new Response('torrent');
		const path = url.split('/magnet/')[1] ?? url;
		const token = String((init.headers as Record<string, string>).Authorization ?? '').slice(7);
		const body = new URLSearchParams(String(init.body ?? ''));
		calls.push({ path, token });
		await before(path, calls.filter((call) => call.path === 'upload').length);
		const mine = accounts[token] ?? [];
		const ok = (data: unknown) => new Response(JSON.stringify({ status: 'success', data }));
		// A file of the release its name is made of.
		if (path === 'upload' || path === 'upload/file') {
			const wanted = path === 'upload' ? /btih:([0-9a-f]{40})/.exec(body.get('magnets[]')!)![1] : ((init.body as FormData).get('files[]') as File).name;
			let row = mine.find((each) => each.hash === wanted);
			if (!row) {
				if (!ids.has(wanted)) ids.set(wanted, nextId++);
				mine.push((row = { id: ids.get(wanted)!, hash: wanted }));
			}
			if (path === 'upload/file') await uploadedFile();
			return ok({ [path === 'upload' ? 'magnets' : 'files']: [{ id: row.id, hash: wanted, ready: false }] });
		}
		if (path === 'delete') return mine.splice(mine.findIndex((each) => String(each.id) === body.get('id')), 1), await deleted(), ok({ message: 'deleted' });
		if (path === 'status') {
			const answer = ok({ magnets: mine.map((row) => ({ ...row, filename: 'x', size: 1, status: 'Downloading', statusCode: 1, uploadDate: 1 })), ...sent });
			await listed();
			return answer;
		}
		return ok({ user: { username: token, isPremium: true, premiumUntil: 9e9 } });
	}));
	return calls;
}
const memory = (values: [ProviderId, string][] = []): CredentialStorage => {
	const kept = new Map<ProviderId, string>(values);
	return { get: async (provider) => kept.get(provider) ?? null, set: async (provider, value) => void kept.set(provider, value), remove: async (provider) => void kept.delete(provider) };
};
afterEach(() => vi.unstubAllGlobals());

describe('AllDebrid adds that take a miss out again', () => {
	it('go on with nobody else\'s account, whose own downloads they would delete', async () => {
		const accounts = { a: [] as Magnet[], b: [{ id: 104, hash: hash('5') }] };
		let session!: LibrarySession;
		let open!: () => void;
		const switched = new Promise<void>((resolve) => (open = resolve));
		const calls = allDebrid(accounts, (path, uploads) => {
			if (path !== 'upload') return;
			// The first is still out when the account changes.
			if (uploads === 1) void session.disconnect('ad').then(() => session.connect('ad', 'b')).then(open);
			return switched;
		});
		session = new LibrarySession(memory([['ad', 'a']]), undefined, null);
		await session.loadCredentials();
		const result = await session.addMany('ad', ['1', '2', '3', '4', '5', '6'].map((digit) => ({ kind: 'hash', hash: hash(digit) })), { cachedOnly: true });
		expect(accounts.b).toHaveLength(1);
		expect(calls.filter(({ path, token }) => token === 'b' && (path === 'upload' || path === 'delete'))).toEqual([]);
		expect(accounts.a).toEqual([]);
		expect(result.failed.at(-1)?.message).toContain('changed');
	});

	it('leave a download pressed while a check of the same release runs', async () => {
		const accounts = { a: [] as Magnet[] };
		let pressed: Promise<void> | null = null;
		// Between the check's look at the library and its upload.
		allDebrid(accounts, undefined, async () => {
			pressed ??= addMagnet('ad', 'a', hash('1'));
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		expect(await cachedAdd({ provider: 'ad', hash: hash('1') }, 'a', { keep: false }, async () => undefined)).toBe('uncached');
		await pressed;
		expect(accounts.a.map((row) => row.hash)).toEqual([hash('1')]);
	});

	it('leave a download pressed after a batch listed the library', async () => {
		const accounts = { a: [] as Magnet[] };
		let pressed: Promise<void> | null = null;
		allDebrid(accounts, async (path, uploads) => {
			if (path === 'upload' && uploads === 1) await (pressed ??= addMagnet('ad', 'a', hash('5')));
		});
		const session = new LibrarySession(memory([['ad', 'a']]), undefined, null);
		await session.loadCredentials();
		await session.addMany('ad', ['1', '2', '3', '4', '5'].map((digit) => ({ kind: 'hash', hash: hash(digit) })), { cachedOnly: true });
		expect(accounts.a.map((row) => row.hash)).toEqual([hash('5')]);
	});

	const file = (digit: string) => ({ uri: `file:///${digit}.torrent`, name: hash(digit) });
	const later = (ms = 20) => new Promise<void>((resolve) => setTimeout(resolve, ms));

	it('leave a .torrent file sent while a check of the same release runs, which answers later', async () => {
		const accounts = { a: [] as Magnet[] };
		let sent: Promise<void> | null = null;
		allDebrid(accounts, undefined, async () => {
			sent ??= addTorrentFile('ad', 'a', file('1'));
			await later(5);
		}, {}, () => later(60));
		expect(await cachedAdd({ provider: 'ad', hash: hash('1') }, 'a', { keep: false }, async () => undefined)).toBe('uncached');
		await sent;
		expect(accounts.a.map((row) => row.hash)).toEqual([hash('1')]);
	});

	it.each(['answers', 'gets lost'])('leave a .torrent file sent after a batch listed the library, whose answer %s', async (what) => {
		const accounts = { a: [] as Magnet[] };
		let sent: Promise<unknown> | null = null;
		allDebrid(accounts, (path) => {
			if (path === 'upload') sent ??= addTorrentFile('ad', 'a', file('2')).catch((error: Error) => error);
		}, undefined, {}, async () => {
			await later();
			if (what === 'gets lost') throw new TypeError('Network request failed');
		});
		const session = new LibrarySession(memory([['ad', 'a']]), undefined, null);
		await session.loadCredentials();
		await session.addMany('ad', ['1', '2'].map((digit) => ({ kind: 'hash', hash: hash(digit) })), { cachedOnly: true });
		await sent;
		expect(accounts.a.map((row) => row.hash)).toEqual([hash('2')]);
	});

	it('take out what the app itself had deleted in between', async () => {
		const accounts = { a: [] as Magnet[] };
		allDebrid(accounts);
		await addMagnet('ad', 'a', hash('6'));
		await deleteLibraryItem('ad', 'a', `ad:${accounts.a[0].id}`);
		expect(await cachedAdd({ provider: 'ad', hash: hash('6') }, 'a', {}, async () => undefined)).toBe('uncached');
		expect(accounts.a).toEqual([]);
	});

	it('leave a download added again before its delete was answered', async () => {
		const accounts = { a: [] as Magnet[] };
		let answer!: () => void;
		const answered = new Promise<void>((resolve) => (answer = resolve));
		let again: Promise<void> | null = null;
		allDebrid(accounts, async (path, uploads) => {
			if (path !== 'upload' || uploads !== 1) return;
			await (again ??= (async () => {
				await addMagnet('ad', 'a', hash('2'));
				const deleting = deleteLibraryItem('ad', 'a', `ad:${accounts.a[0].id}`);
				await later();
				await addMagnet('ad', 'a', hash('2'));
				answer();
				await deleting;
			})());
		}, undefined, {}, undefined, () => answered);
		const session = new LibrarySession(memory([['ad', 'a']]), undefined, null);
		await session.loadCredentials();
		await session.addMany('ad', ['1', '2'].map((digit) => ({ kind: 'hash', hash: hash(digit) })), { cachedOnly: true });
		expect(accounts.a.map((row) => row.hash)).toContain(hash('2'));
	});

	it('leave a download added a moment ago that the library does not list yet, and say so', async () => {
		const accounts = { a: [] as Magnet[] };
		allDebrid(accounts, undefined, undefined, { magnets: [] });
		await addMagnet('ad', 'a', hash('7'));
		await expect(cachedAdd({ provider: 'ad', hash: hash('7') }, 'a', {}, async () => undefined)).rejects.toThrow('left in your library');
		expect(accounts.a).toHaveLength(1);
	});

	it.each([
		['is said to be partial', { fullsync: false, magnets: [] }],
		['names no magnets', { magnets: undefined }],
		['has a row without a hash', { magnets: [{ id: 9 }] }],
		['has a row without an id', { magnets: [{ hash: hash('9') }] }],
	])('add nothing on a list of the library that %s', async (_what, sent) => {
		const accounts = { a: [{ id: 77, hash: hash('1') }] };
		const calls = allDebrid(accounts, undefined, undefined, sent);
		await expect(cachedAdd({ provider: 'ad', hash: hash('1') }, 'a', { keep: false }, async () => undefined)).rejects.toThrow('whole library');
		await expect(addMagnet('ad', 'a', hash('1'), undefined, { cachedOnly: true })).rejects.toThrow('whole library');
		expect(accounts.a).toHaveLength(1);
		expect(calls.map(({ path }) => path)).toEqual(['status', 'status']);
	});
});

describe('adds of one service', () => {
	const signedIn = async (accounts: Record<string, Magnet[]>) => {
		const calls = allDebrid(accounts);
		const session = new LibrarySession(memory([['ad', 'a']]), undefined, null);
		await session.loadCredentials();
		return { calls, session, uploads: () => calls.filter(({ path }) => path.startsWith('upload')).length };
	};
	const file = { uri: 'file:///1.torrent', name: hash('1') };
	/** Something else is adding until it is let go. */
	const busy = () => {
		let finish!: () => void;
		void addRuns.single('ad', () => new Promise<void>((resolve) => (finish = resolve)));
		return new Promise<() => void>((resolve) => setTimeout(() => resolve(finish), 1));
	};

	it.each([
		['a magnet', (session: LibrarySession) => session.add('ad', hash('1'))],
		['a file', (session: LibrarySession) => session.addFile('ad', file)],
		['a hash list', (session: LibrarySession) => session.addMany('ad', [{ kind: 'hash', hash: hash('1') }], { cachedOnly: true })],
	])('wait for the one under way: %s', async (_what, add) => {
		const { session, uploads } = await signedIn({ a: [] });
		const finish = await busy();
		const adding = add(session);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(uploads()).toBe(0);
		finish();
		await adding;
		expect(uploads()).toBe(1);
	});

	it.each([
		['a magnet', (session: LibrarySession) => session.add('ad', hash('1'))],
		['a file', (session: LibrarySession) => session.addFile('ad', file)],
	])('are for the account they were pressed under: %s', async (_what, add) => {
		const accounts = { a: [] as Magnet[], b: [] as Magnet[] };
		const { session } = await signedIn(accounts);
		const finish = await busy();
		const adding = add(session).catch((error: Error) => error.message);
		await session.disconnect('ad');
		await session.connect('ad', 'b');
		finish();
		expect(await adding).toContain('changed');
		expect(accounts).toEqual({ a: [], b: [] });
	});

	it.each([
		['a magnet', (session: LibrarySession) => session.add('ad', hash('1'))],
		['a file', (session: LibrarySession) => session.addFile('ad', file)],
		['a list', async (session: LibrarySession) => {
			const { failed } = await session.addMany('ad', [{ kind: 'hash', hash: hash('1') }], { cachedOnly: true });
			if (failed.length) throw new Error(failed[0].message);
		}],
		['a check', (session: LibrarySession) => cachedAdd({ provider: 'ad', hash: hash('1') }, 'a', { still: session.scope('ad') }, async () => undefined)],
	])('are for that account also after waiting for the release itself: %s', async (_what, add) => {
		const accounts = { a: [] as Magnet[], b: [] as Magnet[] };
		const { calls, session } = await signedIn(accounts);
		let finish!: () => void;
		void inTurn('ad', hash('1'), () => new Promise<void>((resolve) => (finish = resolve)));
		const adding = Promise.resolve(add(session)).then(() => 'added', (error: Error) => error.message);
		await new Promise((resolve) => setTimeout(resolve, 5));
		await session.disconnect('ad');
		await session.connect('ad', 'b');
		calls.length = 0;
		finish();
		expect(await adding).toContain('changed');
		expect(calls.filter(({ token, path }) => token === 'a' && !path.includes('user'))).toEqual([]);
		expect(accounts).toEqual({ a: [], b: [] });
	});

	it('is for the account a check began under, when that is left while the library is listed', async () => {
		const accounts = { a: [] as Magnet[] };
		let same = true;
		allDebrid(accounts, undefined, () => (same = false));
		await expect(cachedAdd({ provider: 'ad', hash: hash('1') }, 'a', { still: () => same }, async () => undefined)).rejects.toThrow('changed');
		same = true;
		await expect(addMagnet('ad', 'a', hash('1'), undefined, { cachedOnly: true, still: () => same })).rejects.toThrow('changed');
		expect(accounts.a).toEqual([]);
	});

	const cast = () => castRelease('ad', { imdbId: 'tt1', kind: 'movie', hash: hash('3') }, { token: 'a' }, undefined, undefined, async () => Promise.reject(new Error('waiting'))).catch((error: Error) => error.message);
	it('include a cast, which waits for the one under way', async () => {
		const { uploads } = await signedIn({ a: [] });
		const finish = await busy();
		const casting = cast();
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(uploads()).toBe(0);
		finish();
		expect(await casting).toBe('waiting');
		expect(uploads()).toBe(1);
	});

	it('include a cast, which goes between two adds of a run and not behind it', async () => {
		const { uploads } = await signedIn({ a: [] });
		const run = new AbortController();
		const added: number[] = [];
		const running = addRuns.only('ad', async () => {
			for (const at of [1, 2, 3]) await addRuns.paced('ad', run.signal, async () => void added.push(at));
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(await cast()).toBe('waiting');
		expect([uploads(), added.length < 3]).toEqual([1, true]);
		run.abort();
		await running;
	});

	it('are for the account they were pressed under, when a look for a program came first', async () => {
		const accounts = { a: [] as Magnet[], b: [] as Magnet[] };
		const { session } = await signedIn(accounts);
		const still = session.scope('ad');
		await session.disconnect('ad');
		await session.connect('ad', 'b');
		expect((await session.addMany('ad', [{ kind: 'hash', hash: hash('1') }], { still })).failed[0].message).toContain('changed');
		await expect(session.addFile('ad', file, still)).rejects.toThrow('changed');
		expect(accounts).toEqual({ a: [], b: [] });
	});

	it('let a pressed one go before the rest of a list', async () => {
		const accounts = { a: [] as Magnet[] };
		const { session } = await signedIn(accounts);
		const list = session.addMany('ad', ['1', '2', '3', '4', '5', '6'].map((digit) => ({ kind: 'hash', hash: hash(digit) })));
		await session.add('ad', hash('9'));
		expect(accounts.a.length).toBeLessThanOrEqual(3);
		await list;
		expect(accounts.a).toHaveLength(7);
	});
});
