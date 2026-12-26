import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-secure-store', () => ({
	getItemAsync: vi.fn(),
	setItemAsync: vi.fn(),
	deleteItemAsync: vi.fn(),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

import type { ProviderId } from './model';
import type { SessionApi } from './session';
import { ProviderApiError } from './providerApi';
import { LibrarySession, STOPPED } from './session';
import type { CredentialStorage } from './storage';

const storage = (): CredentialStorage => {
	const values = new Map<ProviderId, string>();
	return {
		get: async (provider) => values.get(provider) ?? null,
		set: async (provider, token) => void values.set(provider, token),
		remove: async (provider) => void values.delete(provider),
	};
};

const deferred = <T,>() => {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
};

const row = (id: string) => ({
	id,
	provider: 'rd' as const,
	title: id,
	filename: `${id}.mkv`,
	hash: '',
	size: 1,
	progress: 100,
	status: 'finished' as const,
	serviceStatus: 'downloaded',
	added: '2026-01-01T00:00:00.000Z',
	files: [],
});

const api = (listLibrary: SessionApi['listLibrary']): SessionApi => ({
	validateCredential: vi.fn(async () => ({ label: 'account' })),
	listLibrary,
	getLibraryDetail: vi.fn(),
	resolveFile: vi.fn(),
	addMagnet: vi.fn(),
	deleteLibraryItem: vi.fn(),
	selectRealDebridFiles: vi.fn(),
	renewCredential: vi.fn(),
	addTorrentFile: vi.fn(),
	addWebDownload: vi.fn(),
	reinsertItem: vi.fn(),
	findRealDebridUncached: vi.fn(),
	heldLinks: vi.fn(),
	cachedHashes: vi.fn(),
});

describe('secure session lifecycle', () => {
	it('does not save a rejected credential', async () => {
		const saved = storage();
		const session = new LibrarySession(saved, {
			...api(vi.fn()),
			validateCredential: vi.fn(async () => { throw new Error('bad token'); }),
		});
		await expect(session.connect('rd', 'bad')).rejects.toThrow('bad token');
		expect(session.snapshot().connected.rd).toBe(false);
		expect(await saved.get('rd')).toBeNull();
	});

	it('drops stale provider responses after disconnect', async () => {
		let resolveList!: (rows: ReturnType<typeof row>[]) => void;
		const list = vi.fn(() => new Promise<ReturnType<typeof row>[]>((resolve) => { resolveList = resolve; }));
		const session = new LibrarySession(storage(), api(list as SessionApi['listLibrary']));
		await session.connect('rd', 'token');
		const refresh = session.refreshProvider('rd');
		await session.disconnect('rd');
		resolveList([row('stale')]);
		await refresh;
		expect(session.snapshot().connected.rd).toBe(false);
		expect(session.snapshot().items).toEqual([]);
	});

	it('keeps a prior successful library when a later refresh fails', async () => {
		const list = vi.fn()
			.mockResolvedValueOnce([row('kept')])
			.mockRejectedValueOnce(new Error('temporary outage'));
		const session = new LibrarySession(storage(), api(list as SessionApi['listLibrary']));
		await session.connect('rd', 'token');
		await session.refreshProvider('rd');
		await session.refreshProvider('rd');
		expect(session.snapshot().items.map((entry) => entry.id)).toEqual(['kept']);
		expect(session.snapshot().failures[0].message).toBe('temporary outage');
	});

	it('captures the credential-read generation before awaiting secure storage', async () => {
		const values = new Map<ProviderId, string>([['rd', 'old-token']]);
		const read = deferred<string | null>();
		const saved: CredentialStorage = {
			get: async (provider) => provider === 'rd' ? read.promise : values.get(provider) ?? null,
			set: async (provider, token) => void values.set(provider, token),
			remove: async (provider) => void values.delete(provider),
		};
		const session = new LibrarySession(saved, api(vi.fn()));
		const loading = session.loadCredentials();
		await session.disconnect('rd');
		read.resolve('old-token');
		await loading;
		expect(session.snapshot().connected.rd).toBe(false);
	});

	it('does not let a stale refresh clear a newer refresh loading state', async () => {
		const first = deferred<ReturnType<typeof row>[]>();
		const second = deferred<ReturnType<typeof row>[]>();
		const list = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
		const session = new LibrarySession(storage(), api(list as SessionApi['listLibrary']));
		await session.connect('rd', 'token');
		const oldRefresh = session.refreshProvider('rd');
		const newRefresh = session.refreshProvider('rd');
		first.resolve([row('stale')]);
		await Promise.resolve();
		expect(session.snapshot().loading.rd).toBe(true);
		second.resolve([row('fresh')]);
		await Promise.all([oldRefresh, newRefresh]);
		expect(session.snapshot().items.map((entry) => entry.id)).toEqual(['fresh']);
		expect(session.snapshot().loading.rd).toBe(false);
	});

	it('notifies loading start and each provider settle independently', async () => {
		const rd = deferred<ReturnType<typeof row>[]>();
		const ad = deferred<ReturnType<typeof row>[]>();
		const list = vi.fn((provider: ProviderId) => provider === 'rd' ? rd.promise : ad.promise);
		const session = new LibrarySession(storage(), api(list as SessionApi['listLibrary']));
		await session.connect('rd', 'rd-token');
		await session.connect('ad', 'ad-token');
		const snapshots: Array<{ rd: boolean; ad: boolean; items: string[] }> = [];
		const unsubscribe = session.subscribe(() => {
			const current = session.snapshot();
			snapshots.push({ rd: current.loading.rd, ad: current.loading.ad, items: current.items.map((entry) => entry.id) });
		});
		const refresh = session.refreshAll();
		await Promise.resolve();
		expect(snapshots.some((entry) => entry.rd && entry.ad)).toBe(true);
		rd.resolve([row('rd-row')]);
		await Promise.resolve();
		expect(snapshots.some((entry) => entry.items.includes('rd-row') && entry.ad)).toBe(true);
		ad.resolve([row('ad-row')]);
		await refresh;
		unsubscribe();
		expect(session.snapshot().items.map((entry) => entry.id)).toEqual(['rd-row', 'ad-row']);
	});

	it('rejects a file open that resolves after disconnect', async () => {
		const open = deferred<string>();
		const session = new LibrarySession(storage(), { ...api(vi.fn()), resolveFile: vi.fn(() => open.promise) });
		await session.connect('rd', 'token');
		const pending = session.openFile('rd', row('item'), 'file');
		await session.disconnect('rd');
		open.resolve('https://cdn.example/file');
		await expect(pending).rejects.toThrow('Connection changed');
	});

	it('serializes credential writes across cancelled connect operations', async () => {
		const values = new Map<ProviderId, string>();
		const oldSet = deferred<void>();
		const writes: string[] = [];
		const saved: CredentialStorage = {
			get: async (provider) => values.get(provider) ?? null,
			set: async (provider, token) => {
				writes.push(`set:${token}`);
				if (token === 'old-token') await oldSet.promise;
				values.set(provider, token);
			},
			remove: async (provider) => { writes.push('remove'); values.delete(provider); },
		};
		const validate = vi.fn(async () => ({}));
		const session = new LibrarySession(saved, { ...api(vi.fn()), validateCredential: validate });
		const oldConnect = session.connect('rd', 'old-token');
		await vi.waitFor(() => expect(writes).toEqual(['set:old-token']));
		const disconnect = session.disconnect('rd');
		const newConnect = session.connect('rd', 'new-token');
		oldSet.resolve();
		await expect(oldConnect).rejects.toThrow('cancelled');
		await disconnect;
		await newConnect;
		expect(await saved.get('rd')).toBe('new-token');
		expect(writes).toEqual(['set:old-token', 'remove', 'remove', 'set:new-token']);
	});

	it('surfaces secure-store removal failures after clearing the in-memory session', async () => {
		const saved: CredentialStorage = {
			get: async () => null,
			set: async () => undefined,
			remove: async () => { throw new Error('keychain unavailable'); },
		};
		const session = new LibrarySession(saved, api(vi.fn()));
		await expect(session.connect('rd', 'token')).resolves.toBeUndefined();
		await expect(session.disconnect('rd')).rejects.toThrow('keychain unavailable');
		expect(session.snapshot().connected.rd).toBe(false);
		expect(session.snapshot().failures[0]?.message).toContain('Secure credential removal failed');
	});

	it('renews an expiring device sign-in before listing and saves the new token', async () => {
		const saved = storage();
		await saved.set('rd', JSON.stringify({ token: 'old', refresh: 'device', clientId: 'C', clientSecret: 'S', expiresAt: Date.now() - 1 }));
		const list = vi.fn(async () => [row('rd:1')]);
		const renew = vi.fn(async (_provider: ProviderId, credential: { token: string }) => ({ ...credential, token: 'fresh', expiresAt: Date.now() + 86_400_000 }));
		const session = new LibrarySession(saved, { ...api(list), renewCredential: renew });
		await session.loadCredentials();
		await Promise.all([session.refreshProvider('rd'), session.refreshProvider('rd')]);
		expect(renew).toHaveBeenCalledTimes(1);
		expect(list).toHaveBeenLastCalledWith('rd', 'fresh', expect.anything());
		expect(JSON.parse((await saved.get('rd')) ?? '{}')).toMatchObject({ token: 'fresh', refresh: 'device' });
	});

	it('shows a failed renewal instead of listing with a dead token', async () => {
		const saved = storage();
		await saved.set('dl', JSON.stringify({ token: 'old', refresh: 'r', expiresAt: 1 }));
		const list = vi.fn();
		const session = new LibrarySession(saved, { ...api(list), renewCredential: vi.fn(async () => { throw new Error('Sign in again.'); }) });
		await session.loadCredentials();
		await session.refreshProvider('dl');
		expect(list).not.toHaveBeenCalled();
		expect(session.snapshot().failures[0]).toMatchObject({ provider: 'dl', message: 'Sign in again.' });
	});

	it('keeps the account label across a restart and still reads a bare key from older installs', async () => {
		const saved = storage();
		await new LibrarySession(saved, api(vi.fn())).connect('tb', '  key  ');
		const restarted = new LibrarySession(saved, api(vi.fn()));
		await restarted.loadCredentials();
		expect(restarted.snapshot().labels.tb).toBe('account');

		await saved.set('ad', 'bare-key');
		const list = vi.fn(async () => []);
		const older = new LibrarySession(saved, api(list));
		await older.loadCredentials();
		await older.refreshProvider('ad');
		expect(list).toHaveBeenCalledWith('ad', 'bare-key', expect.anything());
	});

	it('lists a provider again a few seconds after an add, since TorBox lists a new torrent late', async () => {
		vi.useFakeTimers();
		try {
			// 2026-11-09 on the Pixel 6: TorBox answered createtorrent, the refresh right after it
			// did not list the torrent yet, and a manual refresh seconds later did.
			const added = { ...row('tb:9'), provider: 'tb' as const };
			let listed = false;
			const listLibrary = vi.fn(async () => (listed ? [added] : []));
			const saved = storage();
			await saved.set('tb', 'token');
			const session = new LibrarySession(saved, { ...api(listLibrary), addMagnet: vi.fn(async () => { setTimeout(() => { listed = true; }, 1000); }) });
			await session.loadCredentials();
			await session.addMany('tb', [{ kind: 'hash', hash: 'a'.repeat(40) }]);
			expect(session.snapshot().items).toEqual([]);
			await vi.advanceTimersByTimeAsync(5000);
			expect(session.snapshot().items.map((item) => item.id)).toEqual(['tb:9']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('marks Real-Debrid rows uncached only after the 100-row lookup, and keeps the marks across a refresh', async () => {
		const saved = storage();
		await saved.set('rd', 'token');
		const findRealDebridUncached = vi.fn(async () => new Set(['rd:b']));
		const session = new LibrarySession(saved, { ...api(vi.fn(async () => [row('rd:a'), row('rd:b')])), findRealDebridUncached });
		await session.loadCredentials();
		await session.refreshAll();
		expect(session.snapshot().items.filter((item) => item.uncached)).toEqual([]);
		expect(session.snapshot().rdUncachedChecked).toBe(false);
		await session.checkRdUncached();
		expect(session.snapshot().items.filter((item) => item.uncached).map((item) => item.id)).toEqual(['rd:b']);
		await session.refreshAll();
		expect(session.snapshot().items.filter((item) => item.uncached).map((item) => item.id)).toEqual(['rd:b']);
	});

	it('hands out a connected provider\'s key, never the demo\'s or one it lacks', async () => {
		const saved = storage();
		await saved.set('rd', 'token');
		await saved.set('tb', 'dmmdemo');
		const session = new LibrarySession(saved, api(vi.fn(async () => [])));
		await session.loadCredentials();
		expect([await session.providerToken('rd'), await session.providerToken('tb'), await session.providerToken('ad')]).toEqual(['token', null, null]);
	});
});

describe('what DMM tools take from the session', () => {
	it('gives one login with its account name, never the demo one', async () => {
		const session = new LibrarySession(storage(), api(vi.fn(async () => [])));
		await session.connect('rd', { token: 'rd-token' });
		expect(await session.login('rd')).toMatchObject({ token: 'rd-token', label: 'account' });
		await expect(session.login('tb')).rejects.toThrow();
	});

	it('holds this device\'s logins for a TV linked from it', async () => {
		const session = new LibrarySession(storage(), api(vi.fn(async () => [])));
		await session.connect('tb', { token: 'tb-token' });
		expect(JSON.stringify(await session.deviceState())).toContain('tb-token');
		expect(await session.easynewsLogin()).toBeNull();
	});
});

describe('merging same-hash rows', () => {
	type Copy = { selected: string[]; linked?: boolean; uncached?: boolean; status?: 'finished' | 'downloading'; notice?: string };
	const setup = async (copies: Record<string, Copy>, fails?: boolean) => {
		const order: string[] = [];
		const provider = api(vi.fn(async () => []));
		provider.getLibraryDetail = vi.fn(async (_provider, _token, id: string) => {
			if (!copies[id]) throw new Error('gone');
			const { selected, ...rest } = copies[id];
			return { ...row(id), linked: true, ...rest, files: ['1', '2', '3', '4'].map((file) => ({ id: file, name: file, size: 1, selected: selected.includes(file) })) };
		}) as unknown as SessionApi['getLibraryDetail'];
		provider.reinsertItem = vi.fn(async (_token, item, files, _signal, whole) => {
			order.push(`reinsert ${item.id} ${files} ${whole}`);
			if (fails) throw new Error('refused');
		}) as SessionApi['reinsertItem'];
		provider.deleteLibraryItem = vi.fn(async (_provider, _token, id) => void order.push(`delete ${id}`)) as unknown as SessionApi['deleteLibraryItem'];
		const session = new LibrarySession(storage(), provider);
		await session.connect('rd', 'token');
		return { order, session, provider };
	};
	const group = [{ ...row('rd:1'), reinsertable: true }, { ...row('rd:2'), reinsertable: true }];
	const merge = async (copies: Record<string, Copy>, fails?: boolean) => {
		const { order, session } = await setup(copies, fails);
		return { order, result: await session.merge([group]) };
	};

	it('reinserts with the files of every copy, in full, before deleting the others', async () => {
		const { order } = await merge({ 'rd:1': { selected: ['1', '2'] }, 'rd:2': { selected: ['3'] } });
		expect(order).toEqual(['reinsert rd:2 1,2,3 true', 'delete rd:1']);
	});
	it('keeps the copy that already has every file, whichever it is', async () => {
		expect((await merge({ 'rd:1': { selected: ['1', '2', '3'] }, 'rd:2': { selected: ['3'] } })).order).toEqual(['delete rd:2']);
		expect((await merge({ 'rd:1': { selected: ['1'] }, 'rd:2': { selected: ['1'] } })).order).toEqual(['delete rd:1']);
	});
	it('does not settle for a full copy Real-Debrid no longer serves whole', async () => {
		expect((await merge({ 'rd:1': { selected: ['1'] }, 'rd:2': { selected: ['1', '2'], uncached: true, linked: false } })).order).toEqual(['reinsert rd:2 1,2 true', 'delete rd:1']);
		expect((await merge({ 'rd:1': { selected: ['1'] }, 'rd:2': { selected: ['1', '2'], notice: 'Some of these files have expired.', linked: false } })).order).toEqual(['reinsert rd:2 1,2 true', 'delete rd:1']);
		// Its links were not in the answer at all: nothing proves it can be played.
		expect((await merge({ 'rd:1': { selected: ['1'] }, 'rd:2': { selected: ['1', '2'], linked: undefined } })).order).toEqual(['reinsert rd:2 1,2 true', 'delete rd:1']);
	});
	it('deletes nothing when the reinsert fails', async () => {
		const { order, result } = await merge({ 'rd:1': { selected: ['1'] }, 'rd:2': { selected: ['2'] } }, true);
		expect(order).toEqual(['reinsert rd:2 1,2 true']);
		expect(result.failed).toHaveLength(1);
	});
	it('touches nothing when a copy cannot be read, shows no selection or is not finished', async () => {
		for (const bad of [undefined, { selected: [] }, { selected: ['1'], status: 'downloading' as const }]) {
			const { order, result } = await merge({ 'rd:1': { selected: ['1', '2'] }, ...(bad ? { 'rd:2': bad } : {}) });
			expect([order, result.failed.length]).toEqual([[], 1]);
		}
	});
	it('reads one copy at a time, and asks no more once Real-Debrid wants fewer requests', async () => {
		const copies = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`rd:${index}`, { selected: ['1'] }]));
		const { session, provider } = await setup(copies);
		const groups = [0, 10, 20, 30].map((from) => Object.keys(copies).slice(from, from + 10).map(row));
		const read = provider.getLibraryDetail;
		let running = 0;
		let most = 0;
		provider.getLibraryDetail = vi.fn(async (...args: Parameters<typeof read>) => {
			most = Math.max(most, ++running);
			await new Promise((resolve) => setTimeout(resolve, 0));
			running--;
			return read(...args);
		});
		expect((await session.merge(groups)).done).toBe(4);
		expect(most).toBe(1);
		const refused = vi.fn(async () => { throw new ProviderApiError('rd', 'too many requests', 'http_429', 429); });
		provider.getLibraryDetail = refused;
		expect((await session.merge(groups)).failed).toHaveLength(4);
		expect(refused).toHaveBeenCalledTimes(1);
	});
	it('gives no demo login to a DMM route', async () => {
		await expect((await setup({})).session.loginForDmm('rd')).rejects.toThrow('of your own');
	});
});

describe('adding many', () => {
	const entries = ['1', '2', '3'].map((digit) => ({ kind: 'hash' as const, hash: digit.repeat(40) }));
	const setup = async (provider: ProviderId, add: SessionApi['addMagnet']) => {
		const mock = api(vi.fn(async () => []));
		mock.addMagnet = add;
		const session = new LibrarySession(storage(), mock);
		await session.connect(provider, 'token');
		return session;
	};
	it('spaces the adds and drops the rest when stopped', async () => {
		vi.useFakeTimers();
		try {
			const add = vi.fn(async () => undefined);
			const session = await setup('rd', add);
			// Past any add of the tests before this one.
			await vi.advanceTimersByTimeAsync(60_000);
			const controller = new AbortController();
			const adding = session.addMany('rd', entries, { paced: true, signal: controller.signal });
			await vi.advanceTimersByTimeAsync(59_000);
			expect(add).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(2_000);
			expect(add).toHaveBeenCalledTimes(2);
			controller.abort();
			const result = await adding;
			expect(add).toHaveBeenCalledTimes(2);
			expect(result.done).toBe(2);
			expect(result.failed.map((failure) => failure.message)).toEqual([STOPPED]);
		} finally {
			vi.useRealTimers();
		}
	});
	it('lists AllDebrid once for a batch of cached-only adds, not for each', async () => {
		const held = [{ ...row('ad:1'), provider: 'ad' as const }];
		const listLibrary = vi.fn(async () => held);
		const listed: unknown[] = [];
		const add = vi.fn(async (...args: unknown[]) => void listed.push(await (args[4] as { listed(): { items: Promise<unknown> } }).listed().items));
		const saved = storage();
		await saved.set('ad', 'token');
		const session = new LibrarySession(saved, { ...api(listLibrary), addMagnet: add as never });
		await session.loadCredentials();
		await session.addMany('ad', entries, { cachedOnly: true });
		expect(listed).toEqual(entries.map(() => held));
		// Once for them, once more to show what was added.
		expect(listLibrary).toHaveBeenCalledTimes(2);
	});
	it('puts a library that cannot be listed down to each entry, instead of failing without a word', async () => {
		const saved = storage();
		await saved.set('ad', 'token');
		const add = vi.fn(async (...args: unknown[]) => void (await (args[4] as { listed?: () => { items: unknown } }).listed?.().items));
		const session = new LibrarySession(saved, { ...api(vi.fn(async () => Promise.reject(new Error('offline')))), addMagnet: add as never });
		await session.loadCredentials();
		const result = await session.addMany('ad', entries, { cachedOnly: true });
		expect(result.failed.map((failure) => failure.message)).toEqual(['offline', 'offline', 'offline']);
	});
	it('gives Real-Debrid one add at a time, whoever asks', async () => {
		let going = 0, most = 0;
		const session = await setup('rd', async () => {
			most = Math.max(most, ++going);
			await new Promise((resolve) => setTimeout(resolve, 5));
			going--;
		});
		await Promise.all([session.addMany('rd', entries), session.addMany('rd', entries.slice(0, 1)), session.add('rd', entries[1].hash)]);
		expect(most).toBe(1);
	});
	it('waits out a rate limit and tries again, but not for ever', async () => {
		vi.useFakeTimers();
		try {
			const limit = new ProviderApiError('tb', 'Slow down', 'http_429', 429);
			const many = Array.from({ length: 10 }, (_, n) => ({ kind: 'hash' as const, hash: String(n).padStart(40, '0') }));
			let asked = 0;
			const passing = (await setup('tb', async () => { if (++asked <= 4) throw limit; })).addMany('tb', many);
			await vi.advanceTimersByTimeAsync(29_000);
			expect(asked).toBe(4);
			await vi.advanceTimersByTimeAsync(10_000);
			expect(await passing).toMatchObject({ done: 10, failed: [] });
			const refusing = vi.fn(async () => Promise.reject(limit));
			const stuck = (await setup('tb', refusing)).addMany('tb', many);
			await vi.advanceTimersByTimeAsync(300_000);
			expect((await stuck).failed).toHaveLength(10);
			expect(refusing.mock.calls.length).toBeLessThanOrEqual(16);
			// One release has somebody waiting for the answer.
			const one = vi.fn(async () => Promise.reject(limit));
			expect((await (await setup('tb', one)).addMany('tb', many.slice(0, 1))).failed).toHaveLength(1);
			expect(one).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
	it('stops asking Debrid-Link once it refuses every add', async () => {
		const add = vi.fn(async () => Promise.reject(new ProviderApiError('dl', 'Quota spent', 'maxTorrent')));
		const result = await (await setup('dl', add)).addMany('dl', entries);
		expect(add).toHaveBeenCalledTimes(1);
		expect(result.failed).toHaveLength(3);
	});
	it.each([
		['a refused login', new ProviderApiError('tb', 'Bad token', 'bad_token', 403)],
		['an AllDebrid key that is no longer valid', new ProviderApiError('ad', 'The auth apikey is invalid', 'provider_error', undefined, 'AUTH_BAD_APIKEY')],
	])('stops at %s', async (_what, refusal) => {
		const add = vi.fn(async () => Promise.reject(refusal));
		const many = Array.from({ length: 30 }, (_, n) => ({ kind: 'hash' as const, hash: String(n).padStart(40, '0') }));
		const result = await (await setup(refusal.provider, add)).addMany(refusal.provider, many);
		// The four that were on their way.
		expect(add.mock.calls.length).toBeLessThanOrEqual(4);
		expect(result.failed).toHaveLength(30);
	});
});
