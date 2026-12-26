import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const store = vi.hoisted(() => new Map<string, string>());
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({
	getItemAsync: vi.fn(async (key: string) => store.get(key) ?? null),
	setItemAsync: vi.fn(async (key: string, value: string) => void store.set(key, value)),
	deleteItemAsync: vi.fn(async (key: string) => void store.delete(key)),
}));

import { setItemAsync } from 'expo-secure-store';
import { EasynewsAccount } from './easynews';
import type { ProviderId } from './model';
import { SavedAccounts, unionStates } from './savedAccounts';
import { LibrarySession, type SessionApi } from './session';
import { _resetSettingsCache } from './settings';
import type { CredentialStorage } from './storage';
import { webPrefs } from './webPrefs';
import { DMM_ORIGIN, OFFICIAL_DMM_ORIGIN, setDmmOrigin } from './tvLink';
import { LoginNotAccepted, type BrowserState, type BrowserStateApi, type SyncIdentity } from './sync';

const storage = (): CredentialStorage => {
	const values = new Map<ProviderId, string>();
	return { get: async (p) => values.get(p) ?? null, set: async (p, t) => void values.set(p, t), remove: async (p) => void values.delete(p) };
};
/** Every token belongs to the account named by its first part: "ann-1" and "ann-2" are Ann's. */
const api = (): SessionApi => ({
	validateCredential: vi.fn(async (_provider: ProviderId, token: string) => {
		if (token.startsWith('bad')) throw new Error('bad token');
		const id = token.split('-')[0];
		return { id, label: `${id}@example.com` };
	}),
	listLibrary: vi.fn(async (provider: ProviderId, token: string) => [{ id: `${provider}:${token}`, provider, title: token } as never]),
	getLibraryDetail: vi.fn(),
	resolveFile: vi.fn(),
	addMagnet: vi.fn(),
	deleteLibraryItem: vi.fn(),
	selectRealDebridFiles: vi.fn(),
	renewCredential: vi.fn(async (_provider, credential) => ({ ...credential, token: `${credential.refresh}-minted`, expiresAt: Date.now() + 3600_000 })),
	addTorrentFile: vi.fn(),
	addWebDownload: vi.fn(),
	reinsertItem: vi.fn(),
	heldLinks: vi.fn(),
	cachedHashes: vi.fn(),
	findRealDebridUncached: vi.fn(),
});

/** DMM's store: a state per login, as /api/browser-state keeps it. Logins in `refused` get its 401. */
const dmm = (rows: Record<string, BrowserState> = {}) => {
	const refused = new Set<string>();
	const rowOf = (identity: SyncIdentity) => {
		const token = 'apiKey' in identity ? identity.apiKey : identity.refreshToken;
		if (refused.has(token)) throw new LoginNotAccepted('401');
		return `${identity.service}:${token.split('-')[0]}`;
	};
	const sync: BrowserStateApi = {
		restore: vi.fn(async (identity) => (rows[rowOf(identity)] ? { ...rows[rowOf(identity)] } : null)),
		save: vi.fn(async (identities, state) => {
			for (const identity of identities) rows[rowOf(identity)] = { ...state };
		}),
	};
	return { rows, refused, sync };
};
const settle = () => vi.advanceTimersByTimeAsync(5000);
const ids = (state: BrowserState | undefined, provider = 'rd') => (JSON.parse(state?.[`dmm:accounts:${provider}`] ?? '[]') as { id: string }[]).map((entry) => entry.id);

/** DMM's /api/sponsor/link and /api/easynews/*. */
const server = () => {
	const calls: { path: string; body: Record<string, unknown> }[] = [];
	vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
		const path = new URL(url).pathname;
		const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
		calls.push({ path, body });
		if (path === '/api/sponsor/link') return Response.json({ isSponsor: true, token: 'SPONSORTOKEN', expiresIn: 7 * 86400 });
		if (path.startsWith('/api/easynews/')) return body.password === 'right' ? Response.json(path.endsWith('search') ? { results: [{ path: 'a.mkv/b.mkv', title: 'b', size: 1, sig: 's' }] } : path.endsWith('link') ? { url: 'https://dl.example.com/x' } : { ok: true }) : Response.json({ error: 'Easynews rejected the username or password' }, { status: 401 });
		throw new Error(`unexpected ${path}`);
	}));
	return calls;
};

beforeEach(() => {
	vi.useFakeTimers();
	store.clear();
	_resetSettingsCache();
});
afterEach(() => {
	setDmmOrigin(OFFICIAL_DMM_ORIGIN);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('saved accounts', () => {
	it('parks the current account when another is added, and switches back, in the format DMM web reads', async () => {
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('rd', { token: 'ann-1', refresh: 'ann-code', clientId: 'C', clientSecret: 'S', expiresAt: Date.now() + 3600_000 });
		await session.addAccount('rd', 'bob-1');
		await session.refreshProvider('rd');
		expect(session.snapshot().labels.rd).toBe('bob@example.com');
		expect(session.savedAccounts('rd')).toEqual([{ id: 'ann', label: 'ann', savedAt: expect.any(Number), keys: { 'rd:clientId': '"C"', 'rd:clientSecret': '"S"', 'rd:refreshToken': '"ann-code"' } }]);
		await settle();
		expect(rows['rd:bob']['rd:accessToken']).toBe('"bob-1"');
		expect(ids(rows['rd:bob'])).toEqual(['ann']);

		await session.switchAccount('rd', 'ann');
		expect(session.snapshot().items).toEqual([]);
		expect(session.snapshot().labels.rd).toBe('ann@example.com');
		expect(session.savedAccounts('rd').map((entry) => entry.id)).toEqual(['bob']);
		await settle();
		expect(rows['rd:ann']['rd:refreshToken']).toBe('"ann-code"');
		expect(ids(rows['rd:ann'])).toEqual(['bob']);
	});

	it('keeps the current account when the other sign-in fails', async () => {
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('tb', 'ann-1');
		await expect(session.addAccount('tb', 'bad')).rejects.toThrow('bad token');
		expect(session.snapshot().labels.tb).toBe('ann@example.com');
		expect(session.savedAccounts('tb')).toEqual([]);
		await settle();
		expect(rows['tb:ann']).toEqual({ 'tb:apiKey': '"ann-1"' });
	});

	it('parks nobody when the same account signs in again', async () => {
		const session = new LibrarySession(storage(), api(), dmm().sync);
		await session.connect('tb', 'ann-1');
		await session.addAccount('tb', 'ann-2');
		expect(session.savedAccounts('tb')).toEqual([]);
	});

	it('refuses to park a login nobody can name, as DMM web does', async () => {
		const provider = api();
		vi.mocked(provider.validateCredential).mockResolvedValue({ label: 'x' });
		const session = new LibrarySession(storage(), provider, dmm().sync);
		await session.connect('tb', 'ann-1');
		await expect(session.addAccount('tb', 'bob-1')).rejects.toThrow('Disconnect it first');
		expect(session.snapshot().connected.tb).toBe(true);
	});

	it("takes DMM web's accounts, and saves its change beside entries it cannot read and accounts added meanwhile", async () => {
		const entry = (id: string) => ({ id, label: id, keys: { 'tb:apiKey': `"${id}-1"` }, savedAt: 1 });
		const odd = { format: 2, who: 'later' };
		const { rows, sync } = dmm({ 'tb:ann': { 'tb:apiKey': '"ann-1"', 'dmm:accounts:tb': JSON.stringify([entry('bob'), odd]), 'dmm:accounts:zz': 'not a list', 'settings:unknown': '1' } });
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('tb', 'ann-1');
		await settle();
		expect(session.savedAccounts('tb').map((account) => account.id)).toEqual(['bob']);
		rows['tb:ann']['dmm:accounts:tb'] = JSON.stringify([entry('bob'), odd, entry('cat')]);
		await session.forgetAccount('tb', 'bob');
		await settle();
		expect(JSON.parse(rows['tb:ann']['dmm:accounts:tb'])).toEqual([odd, entry('cat')]);
		expect(rows['tb:ann']).toMatchObject({ 'dmm:accounts:zz': 'not a list', 'settings:unknown': '1' });
	});

	it('carries what is saved behind the old account over to the new one', async () => {
		const { rows, sync } = dmm({ 'tb:ann': { 'tb:apiKey': '"ann-1"', 'trakt:accessToken': '"T"', 'trakt:refreshToken': '"R"', 'settings:unknown': '1', 'en:account': '{"username":"u","password":"p"}' } });
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('tb', 'ann-1');
		await session.addAccount('tb', 'bob-1');
		await settle();
		expect(rows['tb:bob']).toMatchObject({ 'tb:apiKey': '"bob-1"', 'settings:unknown': '1', 'trakt:refreshToken': '"R"', 'en:account': '{"username":"u","password":"p"}' });
	});

	it('leaves put.io accounts to the provider that carries them', async () => {
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('ad', 'ann-1');
		await session.connect('pt', 'ann-1');
		await session.addAccount('pt', 'bob-1');
		await settle();
		expect(rows).toEqual({ 'ad:ann': { 'ad:apiKey': '"ann-1"', 'pt:accessToken': '"bob-1"', 'dmm:accounts:pt': expect.any(String) } });
		expect(ids(rows['ad:ann'], 'pt')).toEqual(['ann']);
	});

	it('survives a restart, and keeps a change made while a save was on its way', async () => {
		const accounts = new SavedAccounts();
		const bob = { id: 'bob', label: 'bob', keys: {}, savedAt: 1 };
		await accounts.park('rd', bob);
		const sent = accounts.pending();
		const state = accounts.apply({});
		await accounts.park('rd', { ...bob, id: 'cat' });
		await accounts.saved(state, sent);
		const again = new SavedAccounts();
		await again.load();
		expect(again.list('rd').map((entry) => entry.id)).toEqual(['bob', 'cat']);
		expect(ids(again.apply({}))).toEqual(['cat']);
	});

	it('joins two lists by account', () => {
		const list = (...of: string[]) => ({ 'dmm:accounts:rd': JSON.stringify(of.map((id) => ({ id }))) });
		expect(ids(unionStates(list('a', 'b'), list('b', 'c')))).toEqual(['a', 'b', 'c']);
	});
});

describe('disconnecting during an account switch', () => {
	const parkedBob = async (provider = api()) => {
		const { sync } = dmm();
		const kept = storage();
		const session = new LibrarySession(kept, provider, sync);
		await session.connect('ad', 'ann-9');
		await session.connect('tb', 'bob-1');
		await session.addAccount('tb', 'ann-1');
		await settle();
		return { session, sync, kept };
	};
	const signedOut = async (session: LibrarySession, kept: CredentialStorage) => {
		await settle();
		expect(session.snapshot().connected.tb).toBe(false);
		expect(await kept.get('tb')).toBeNull();
		// Bob can still be picked again; Ann was disconnected.
		expect(session.savedAccounts('tb').map((account) => account.id)).toEqual(['bob']);
	};

	it('calls it off while the saved state is read', async () => {
		const { session, sync, kept } = await parkedBob();
		let release = () => undefined as void;
		vi.mocked(sync.restore).mockImplementationOnce(async () => (await new Promise<void>((resolve) => (release = resolve)), null));
		const switching = session.switchAccount('tb', 'bob');
		const outcome = expect(switching).rejects.toThrow('cancelled');
		await vi.advanceTimersByTimeAsync(10);
		await session.disconnect('tb');
		release();
		await outcome;
		await signedOut(session, kept);
	});

	it('calls it off while the other login is checked', async () => {
		const provider = api();
		const { session, kept } = await parkedBob(provider);
		let release = () => undefined as void;
		vi.mocked(provider.validateCredential).mockImplementationOnce(async () => (await new Promise<void>((resolve) => (release = resolve)), { id: 'bob' }));
		const outcome = expect(session.switchAccount('tb', 'bob')).rejects.toThrow('cancelled');
		await vi.advanceTimersByTimeAsync(10);
		await session.disconnect('tb');
		release();
		await outcome;
		await signedOut(session, kept);
	});

	it('calls it off while the other login is renewed', async () => {
		const provider = api();
		const { session, kept } = await parkedBob(provider);
		let release = () => undefined as void;
		vi.mocked(provider.renewCredential).mockImplementationOnce(async (_provider, credential) => (await new Promise<void>((resolve) => (release = resolve)), { ...credential, expiresAt: Date.now() + 3600_000 }));
		const outcome = expect(session.addAccount('tb', { token: 'cat-1', refresh: 'cat', expiresAt: 1 })).rejects.toThrow('cancelled');
		await vi.advanceTimersByTimeAsync(10);
		await session.disconnect('tb');
		release();
		await outcome;
		await signedOut(session, kept);
	});

	it('lets the first of two switches win and loses neither account', async () => {
		const { session } = await parkedBob();
		const [first, second] = await Promise.allSettled([session.switchAccount('tb', 'bob'), session.addAccount('tb', 'cat-1')]);
		expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected']);
		const signedIn = session.snapshot().labels.tb!.split('@')[0];
		const parked = session.savedAccounts('tb').map((account) => account.id);
		expect([signedIn, ...parked].filter((id) => id !== 'cat').sort()).toEqual(['ann', 'bob']);
	});
});

describe('what is meant for one account', () => {
	it('is never added to another', async () => {
		const provider = api();
		const session = new LibrarySession(storage(), provider, dmm().sync);
		await session.connect('rd', 'ann-1');
		const ann = (await session.providerAccount('rd'))!;
		expect(ann).toEqual({ id: 'ann', token: 'ann-1' });
		await session.add('rd', 'HASH', ann.id);
		expect(provider.addMagnet).toHaveBeenCalledTimes(1);
		await session.addAccount('rd', 'bob-1');
		await expect(session.add('rd', 'HASH', ann.id)).rejects.toThrow('another account');
		expect(provider.addMagnet).toHaveBeenCalledTimes(1);
		await session.disconnect('rd');
		expect(await session.providerAccount('rd')).toBeNull();
	});

	it('finds whose a login from an older install is', async () => {
		const kept = storage();
		await kept.set('rd', 'ann-1');
		const session = new LibrarySession(kept, api(), dmm().sync);
		await session.loadCredentials();
		expect(await session.providerAccount('rd')).toEqual({ id: 'ann', token: 'ann-1' });
		await session.add('rd', 'HASH', 'ann');
	});
});

describe('saving across logins', () => {
	it('does not overwrite what a new login could not read yet', async () => {
		// A provider's outage reads as a refused login at DMM: the row behind it is unread, not empty.
		const { rows, refused, sync } = dmm({ 'ad:ann': { 'ad:apiKey': '"ann-0"', 'settings:unknown': '1' } });
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('tb', 'ann-1');
		await settle();
		refused.add('ann-9');
		await session.connect('ad', 'ann-9');
		await settle();
		expect(rows['ad:ann']).toEqual({ 'ad:apiKey': '"ann-0"', 'settings:unknown': '1' });
		expect(rows['tb:ann']).toMatchObject({ 'ad:apiKey': '"ann-9"' });
		refused.clear();
		session.schedulePush();
		await settle();
		expect(rows['ad:ann']).toEqual({ 'ad:apiKey': '"ann-9"', 'tb:apiKey': '"ann-1"', 'settings:unknown': '1' });
	});

	it("keeps another login's saved state when the first login has none", async () => {
		const { rows, sync } = dmm({ 'tb:ann': { 'tb:apiKey': '"ann-1"', 'settings:unknown': '1' } });
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('tb', 'ann-1');
		await settle();
		// Real-Debrid is asked first and has nothing saved.
		await session.connect('rd', 'ann-2');
		await settle();
		expect(rows['tb:ann']).toEqual({ 'tb:apiKey': '"ann-1"', 'rd:accessToken': '"ann-2"', 'settings:unknown': '1' });
	});
});

describe('a login whose saved state was never read', () => {
	it('has its state merged before the first save when it is a DMM key linked beside a provider', async () => {
		server();
		const { rows, sync } = dmm({ 'rd:ann': { 'rd:accessToken': '"ann-1"' }, 'dmm:key': { 'dmm:apiKey': '"key-1"', 'settings:unknown': '1' } });
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('rd', 'ann-1');
		await settle();
		await session.sponsor!.link('key-1');
		await settle();
		expect(rows['dmm:key']).toEqual({ 'rd:accessToken': '"ann-1"', 'dmm:apiKey': '"key-1"', 'dmm:sponsorToken': expect.any(String), 'settings:unknown': '1' });
	});

	it('has it merged when the key or a provider came out of another saved state', async () => {
		server();
		const { rows, sync } = dmm({
			'rd:ann': { 'rd:accessToken': '"ann-1"', 'ad:apiKey': '"ann-2"', 'dmm:apiKey': '"key-1"' },
			'ad:ann': { 'ad:apiKey': '"ann-2"', 'settings:one': '1' },
			'dmm:key': { 'dmm:apiKey': '"key-1"', 'settings:two': '2' },
		});
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('rd', 'ann-1');
		await settle();
		expect(rows['ad:ann']).toMatchObject({ 'settings:one': '1', 'settings:two': '2' });
		expect(rows['dmm:key']).toMatchObject({ 'settings:one': '1', 'settings:two': '2' });
	});

	it('is not taken as read by an answer for the account before it', async () => {
		const { rows, refused, sync } = dmm({ 'ad:ann': { 'ad:apiKey': '"ann-1"' }, 'tb:bob': { 'tb:apiKey': '"bob-0"', 'settings:unknown': '1' } });
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('ad', 'ann-1');
		await settle();
		refused.add('ann-2');
		await session.connect('tb', 'ann-2');
		await vi.advanceTimersByTimeAsync(10);
		refused.clear();
		// Ann's TorBox state is still on its way when Bob signs in to TorBox, whose own cannot be read yet.
		let release = () => undefined as void;
		const restore = vi.mocked(sync.restore).getMockImplementation()!;
		vi.mocked(sync.restore).mockImplementation(async (identity) => {
			if ('apiKey' in identity && identity.apiKey === 'ann-2') await new Promise<void>((resolve) => (release = resolve));
			return restore(identity);
		});
		session.schedulePush(0);
		await vi.advanceTimersByTimeAsync(10);
		refused.add('bob-1');
		await session.connect('tb', 'bob-1');
		await vi.advanceTimersByTimeAsync(10);
		release();
		refused.clear();
		await settle();
		expect(rows['tb:bob']).toMatchObject({ 'tb:apiKey': '"bob-1"', 'settings:unknown': '1' });
	});
});

describe('saves that overlap', () => {
	it('leaves a login removed while a save was on its way out of the next one', async () => {
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('rd', 'ann-1');
		await session.connect('pt', 'ann-2');
		await settle();
		const save = vi.mocked(sync.save).getMockImplementation()!;
		let release = () => undefined as void;
		// DMM gets it, and answers late.
		vi.mocked(sync.save).mockImplementationOnce(async (...args) => (await save(...args), new Promise<void>((resolve) => (release = resolve))));
		session.schedulePush(0);
		await vi.advanceTimersByTimeAsync(10);
		await session.disconnect('pt');
		release();
		await settle();
		expect(rows['rd:ann']).toEqual({ 'rd:accessToken': '"ann-1"' });
	});

	it('waits for the save before it, which could otherwise land last', async () => {
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('rd', 'ann-1');
		await session.connect('pt', 'ann-2');
		await settle();
		const save = vi.mocked(sync.save).getMockImplementation()!;
		let release = () => undefined as void;
		vi.mocked(sync.save).mockImplementationOnce(async (...args) => (await new Promise<void>((resolve) => (release = resolve)), save(...args)));
		session.schedulePush(0);
		await vi.advanceTimersByTimeAsync(10);
		await session.disconnect('pt');
		await settle();
		release();
		await settle();
		expect(rows['rd:ann']).toEqual({ 'rd:accessToken': '"ann-1"' });
	});

	it('leaves a DMM key unlinked during a save out of the next one', async () => {
		server();
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('rd', 'ann-1');
		await session.sponsor!.link('key-1');
		await settle();
		const save = vi.mocked(sync.save).getMockImplementation()!;
		let release = () => undefined as void;
		vi.mocked(sync.save).mockImplementationOnce(async (...args) => (await save(...args), new Promise<void>((resolve) => (release = resolve))));
		session.schedulePush(0);
		await vi.advanceTimersByTimeAsync(10);
		await session.sponsor!.disconnect();
		release();
		await settle();
		expect(rows['rd:ann']).toEqual({ 'rd:accessToken': '"ann-1"' });
	});
});

describe('guest mode', () => {
	it('opens the app with the DMM API key alone and brings back what is saved behind it', async () => {
		server();
		const { rows, sync } = dmm({ 'dmm:key': { 'dmm:apiKey': '"key-1"', 'settings:unknown': '1' } });
		const session = new LibrarySession(storage(), api(), sync);
		expect(session.snapshot().guest).toBe(false);
		await session.sponsor!.link('key-1');
		expect(session.snapshot().guest).toBe(true);
		await settle();
		expect(sync.restore).toHaveBeenCalledWith({ service: 'dmm', apiKey: 'key-1' });
		expect(rows['dmm:key']).toMatchObject({ 'dmm:apiKey': '"key-1"', 'settings:unknown': '1' });
		// A debrid login ends it and keeps the key.
		await session.connect('ad', 'ann-1');
		expect(session.snapshot().guest).toBe(false);
		await settle();
		expect(rows['ad:ann']).toMatchObject({ 'ad:apiKey': '"ann-1"', 'dmm:apiKey': '"key-1"' });
	});

	it('names the library with the DMM key only after every debrid login', async () => {
		server();
		const session = new LibrarySession(storage(), api(), dmm().sync);
		await session.connect('rd', 'ann-1');
		await session.connect('pt', 'ann-1');
		await session.connect('ad', 'ann-1');
		await session.sponsor!.link('key-1');
		expect(session.titleIdentities().map((identity) => identity.service)).toEqual(['ad', 'rd', 'dmm']);
	});

	it('opens with Easynews alone, which saves nothing at DMM', async () => {
		server();
		const { sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.easynews!.signIn(' ann ', 'right');
		await settle();
		expect([session.snapshot().guest, session.titleIdentities()]).toEqual([true, []]);
		expect(sync.save).not.toHaveBeenCalled();
		await session.easynews!.signOut();
		await settle();
		expect(session.snapshot().guest).toBe(false);
	});

	it('leaves nothing of one person to the next once everything is signed out', async () => {
		server();
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('tb', 'ann-1');
		await session.addAccount('tb', 'bob-1');
		await session.easynews!.signIn('ann', 'right');
		await session.sponsor!.link('key-1');
		await settle();
		await session.disconnect('tb');
		await settle();
		expect(session.snapshot()).toMatchObject({ guest: false, connected: { tb: false } });
		expect([session.sponsor!.apiKey, session.easynews!.username, session.savedAccounts('tb')]).toEqual([null, null, []]);
		await session.connect('ad', 'eve-1');
		await settle();
		expect(rows['ad:eve']).toEqual({ 'ad:apiKey': '"eve-1"' });
		// The first person's copy at DMM stays behind their own logins.
		expect(ids(rows['tb:bob'], 'tb')).toEqual(['ann']);
	});
});

describe('signing out while DMM answers', () => {
	const saved = { 'tb:apiKey': '"ann-1"', 'ad:apiKey': '"ann-3"', 'en:account': '{"username":"u","password":"p"}', 'trakt:refreshToken': '"R"', 'dmm:accounts:tb': JSON.stringify([{ id: 'bob', label: 'bob', keys: { 'tb:apiKey': '"bob-1"' }, savedAt: 1 }]) };
	/** Holds back the next call of a mock until told to let it go. */
	const hold = (mock: Mock<(...args: any[]) => Promise<any>>) => {
		const real = mock.getMockImplementation()!;
		let release = () => undefined as void;
		mock.mockImplementationOnce(async (...args) => {
			const answer = await real(...args);
			await new Promise<void>((resolve) => (release = resolve));
			return answer;
		});
		return () => release();
	};
	const holdsNothing = (session: LibrarySession) => {
		expect(session.snapshot()).toMatchObject({ guest: false, connected: { tb: false, ad: false } });
		expect([session.easynews!.username, session.trakt!.login, session.savedAccounts('tb')]).toEqual([null, null, []]);
		for (const kept of ['easynews', 'trakt', 'accounts', 'sponsor']) expect(store.get(`dmm.library.${kept}`) ?? '').not.toMatch(/"u"|"R"|bob|ann/);
	};

	it('takes nothing from a saved state read before', async () => {
		const { sync } = dmm({ 'tb:ann': saved });
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('tb', 'ann-1');
		await session.disconnect('tb');
		await settle();
		await session.connect('tb', 'ann-1');
		await settle();
		const release = hold(vi.mocked(sync.restore) as never);
		session.schedulePush(0);
		await vi.advanceTimersByTimeAsync(10);
		await session.disconnect('ad');
		await session.disconnect('tb');
		release();
		await settle();
		holdsNothing(session);
	});

	it('takes nothing back once a save made before is through', async () => {
		const { sync } = dmm({ 'tb:ann': saved });
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('tb', 'ann-1');
		await settle();
		const release = hold(vi.mocked(sync.save) as never);
		session.schedulePush(0);
		await vi.advanceTimersByTimeAsync(10);
		await session.disconnect('ad');
		await session.disconnect('tb');
		release();
		await settle();
		holdsNothing(session);
	});

	it('signs in to none of the other providers it was restoring, on disk either', async () => {
		const provider = api();
		const kept = storage();
		const session = new LibrarySession(kept, provider, dmm({ 'tb:ann': saved }).sync);
		await session.connect('tb', 'ann-1');
		const release = hold(vi.mocked(provider.validateCredential) as never);
		await vi.advanceTimersByTimeAsync(10);
		await session.disconnect('tb');
		release();
		await settle();
		holdsNothing(session);
		expect(await kept.get('ad')).toBeNull();
	});

	it('leaves no provider login on disk when it was being stored just then', async () => {
		const kept = storage();
		const set = kept.set;
		let release = () => undefined as void;
		kept.set = async (provider, token) => {
			if (provider === 'ad') await new Promise<void>((resolve) => (release = resolve));
			await set(provider, token);
		};
		const session = new LibrarySession(kept, api(), dmm({ 'tb:ann': saved }).sync);
		await session.connect('tb', 'ann-1');
		await vi.advanceTimersByTimeAsync(10);
		await session.disconnect('tb');
		release();
		await settle();
		holdsNothing(session);
		expect(await kept.get('ad')).toBeNull();
	});

	it('keeps the last write last on disk when an earlier one is slow', async () => {
		const accounts = new SavedAccounts();
		await accounts.load();
		vi.mocked(setItemAsync).mockImplementationOnce(async (key, value) => {
			await new Promise((resolve) => setTimeout(resolve, 100));
			store.set(key, value);
		});
		const parked = accounts.park('tb', { id: 'bob', label: 'bob', keys: {}, savedAt: 1 });
		await vi.advanceTimersByTimeAsync(1);
		const forgotten = accounts.forget();
		await vi.advanceTimersByTimeAsync(200);
		await Promise.all([parked, forgotten]);
		expect(store.get('dmm.library.accounts')).not.toContain('bob');
	});

	it('does not carry a removal of the person before into the next one\'s saved state', async () => {
		const { rows, refused, sync } = dmm({ 'ad:eve': { 'ad:apiKey': '"eve-1"', 'tb:apiKey': '"eve-2"' } });
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('tb', 'ann-1');
		await session.disconnect('tb');
		await settle();
		// Her state cannot be read at the sign-in, but can by the first save.
		refused.add('eve-1');
		await session.connect('ad', 'eve-1');
		await vi.advanceTimersByTimeAsync(10);
		refused.clear();
		await settle();
		expect(rows['ad:eve']['tb:apiKey']).toBe('"eve-2"');
	});
});

/** Holds back the next call of a mock, answer in hand, until told to let it go. */
const holdNext = (mock: unknown) => {
	const held = mock as Mock<(...args: any[]) => Promise<any>>;
	const real = held.getMockImplementation()!;
	let release = () => undefined as void;
	held.mockImplementationOnce(async (...args) => {
		const answer = await real(...args);
		await new Promise<void>((resolve) => (release = resolve));
		return answer;
	});
	return () => release();
};
const soon = () => vi.advanceTimersByTimeAsync(10);

describe('a login that changed while DMM answered for the one before', () => {
	const easynews = { 'en:account': '{"username":"u","password":"p"}', 'dmm:accounts:tb': JSON.stringify([{ id: 'cat', label: 'cat', keys: { 'tb:apiKey': '"cat-1"' }, savedAt: 1 }]) };
	// put.io stays signed in, so nobody ever signs out of everything.
	const start = async () => {
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('pt', 'ann-1');
		await session.connect('tb', 'ann-1');
		await settle();
		Object.assign(rows['tb:ann'], easynews);
		return { rows, sync, session };
	};
	const toBob = async (session: LibrarySession) => {
		await session.disconnect('tb');
		await session.connect('tb', 'bob-1');
	};

	it.each(['read', 'save'] as const)('takes no Easynews login or saved accounts of the last one from a %s', async (kind) => {
		const { rows, sync, session } = await start();
		const release = holdNext(sync.restore);
		if (kind === 'read') void session.easynewsLogin();
		else session.schedulePush(0);
		await soon();
		await toBob(session);
		release();
		await settle();
		expect([session.easynews!.username, session.savedAccounts('tb')]).toEqual([null, []]);
		expect(rows['tb:bob']).toEqual({ 'tb:apiKey': '"bob-1"', 'pt:accessToken': '"ann-1"' });
	});

	it('sends a login no more once it is disconnected', async () => {
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('ad', 'ann-1');
		await session.connect('tb', 'ann-2');
		await settle();
		delete rows['ad:ann'];
		const release = holdNext(sync.restore);
		vi.mocked(sync.restore).mockClear();
		session.schedulePush(0);
		await soon();
		await session.disconnect('tb');
		release();
		await settle();
		expect(sync.restore).not.toHaveBeenCalledWith({ service: 'tb', apiKey: 'ann-2' });
	});

	it('does not reconnect a provider disconnected while a sign-in was being restored', async () => {
		const { rows, sync } = dmm({ 'rd:ann': { 'rd:accessToken': '"ann-2"', 'pt:accessToken': '"ann-1"', 'ad:apiKey': '"ann-3"' } });
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('pt', 'ann-1');
		const release = holdNext(sync.restore);
		await session.connect('rd', 'ann-2');
		await session.disconnect('pt');
		release();
		await settle();
		expect(session.snapshot().connected).toMatchObject({ rd: true, ad: true, pt: false });
		expect(rows['rd:ann']['pt:accessToken']).toBeUndefined();
	});

	it('calls off signing in to a saved account once everything else is signed out', async () => {
		const provider = api();
		const kept = storage();
		const session = new LibrarySession(kept, provider, dmm({ 'rd:ann': { 'rd:accessToken': '"ann-1"', ...easynews } }).sync);
		await session.connect('rd', 'ann-1');
		await settle();
		const release = holdNext(provider.validateCredential);
		const outcome = expect(session.switchAccount('tb', 'cat')).rejects.toThrow('cancelled');
		await soon();
		await session.disconnect('rd');
		release();
		await outcome;
		await settle();
		expect(session.snapshot()).toMatchObject({ guest: false, connected: { tb: false, rd: false } });
		expect(await kept.get('tb')).toBeNull();
	});
});

describe('another DMM server', () => {
	const OTHER = 'http://192.168.1.5:3000';
	const start = async (there: Record<string, BrowserState> = {}) => {
		const servers: Record<string, ReturnType<typeof dmm>> = { [OFFICIAL_DMM_ORIGIN]: dmm(), [OTHER]: dmm(there) };
		const sync: BrowserStateApi = { restore: vi.fn((identity) => servers[DMM_ORIGIN].sync.restore(identity)), save: vi.fn((identities, state) => servers[DMM_ORIGIN].sync.save(identities, state)) };
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('ad', 'ann-1');
		await session.connect('tb', 'ann-2');
		await session.connect('pt', 'ann-3');
		await settle();
		return { session, sync, here: servers[OFFICIAL_DMM_ORIGIN], there: servers[OTHER] };
	};

	it('has every login read there before the first save to it', async () => {
		const { session, there } = await start({ 'ad:ann': { 'ad:apiKey': '"ann-1"' }, 'tb:ann': { 'tb:apiKey': '"ann-2"', 'settings:unknown': '1' } });
		setDmmOrigin(OTHER);
		session.schedulePush();
		await settle();
		expect(there.rows['tb:ann']).toMatchObject({ 'ad:apiKey': '"ann-1"', 'settings:unknown': '1' });
	});

	it('gets nothing from a save begun for the server before', async () => {
		const { session, sync, there } = await start();
		const release = holdNext(sync.restore);
		session.schedulePush(0);
		await soon();
		setDmmOrigin(OTHER);
		release();
		await soon();
		expect(there.sync.save).not.toHaveBeenCalled();
	});

	it('still has to hear of a removal only the server before was told of', async () => {
		const { session, sync, there } = await start({ 'ad:ann': { 'ad:apiKey': '"ann-1"', 'pt:accessToken': '"ann-3"' } });
		await session.disconnect('pt');
		const release = holdNext(sync.save);
		await vi.advanceTimersByTimeAsync(2010);
		setDmmOrigin(OTHER);
		release();
		session.schedulePush(0);
		await settle();
		expect(there.rows['ad:ann']['ad:apiKey']).toBe('"ann-1"');
		expect(there.rows['ad:ann']['pt:accessToken']).toBeUndefined();
	});
});

describe('a merge DMM did not take', () => {
	it('is made again by the next save', async () => {
		server();
		const { rows, sync } = dmm({ 'dmm:key': { 'dmm:apiKey': '"key-1"', 'settings:unknown': '1' } });
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('rd', 'ann-1');
		await settle();
		vi.mocked(sync.save).mockRejectedValueOnce(new Error('DMM answered 503'));
		await session.sponsor!.link('key-1');
		await settle();
		expect(rows['dmm:key']).toEqual({ 'dmm:apiKey': '"key-1"', 'settings:unknown': '1' });
		session.schedulePush();
		await settle();
		expect(rows['dmm:key']).toMatchObject({ 'rd:accessToken': '"ann-1"', 'settings:unknown': '1' });
	});
});

describe('a login DMM could not save to', () => {
	const PREF = 'defaultTorrentsFilter';
	const start = async () => {
		const made = dmm();
		const kept = storage();
		const open = () => new LibrarySession(kept, api(), made.sync);
		const session = open();
		await session.connect('ad', 'ann-1');
		await session.connect('tb', 'ann-2');
		await session.connect('pt', 'ann-3');
		await webPrefs.set(PREF, 'old');
		session.schedulePush();
		await settle();
		expect(made.rows['ad:ann']).toMatchObject({ [`settings:${PREF}`]: 'old', 'pt:accessToken': '"ann-3"' });
		return { ...made, session, open };
	};
	const change = async (session: LibrarySession) => {
		await session.disconnect('pt');
		await webPrefs.set(PREF, 'new');
		session.schedulePush();
		await settle();
	};
	const bothNew = (rows: Record<string, BrowserState>) => {
		for (const row of [rows['ad:ann'], rows['tb:ann']]) {
			expect(row).toMatchObject({ 'ad:apiKey': '"ann-1"', 'tb:apiKey': '"ann-2"', [`settings:${PREF}`]: 'new' });
			expect(row['pt:accessToken']).toBeUndefined();
		}
		expect(webPrefs.get(PREF)).toBe('new');
	};

	it('gets the changes it missed, and does not undo them, once it is back', async () => {
		const { session, rows, refused } = await start();
		refused.add('ann-1');
		await change(session);
		expect(rows['ad:ann'][`settings:${PREF}`]).toBe('old');
		refused.clear();
		session.schedulePush();
		await settle();
		bothNew(rows);
	});

	it('gets them after a restart, by itself', async () => {
		const { session, open, rows, refused } = await start();
		refused.add('ann-1');
		await change(session);
		refused.clear();
		await open().loadCredentials();
		await settle();
		bothNew(rows);
	});

	it('gets them when it is signed in to again', async () => {
		const { session, rows, refused } = await start();
		refused.add('ann-1');
		await change(session);
		await session.connect('ad', 'ann-9');
		await settle();
		expect(session.snapshot().connected.pt).toBe(false);
		expect(webPrefs.get(PREF)).toBe('new');
		for (const row of [rows['ad:ann'], rows['tb:ann']]) {
			expect(row[`settings:${PREF}`]).toBe('new');
			expect(row['pt:accessToken']).toBeUndefined();
		}
	});

	it('gets them when it is the only one left', async () => {
		const { session, rows, refused } = await start();
		refused.add('ann-1');
		await change(session);
		await session.disconnect('tb');
		refused.clear();
		await settle();
		expect(rows['ad:ann'][`settings:${PREF}`]).toBe('new');
		expect(rows['ad:ann']['pt:accessToken']).toBeUndefined();
	});

	it('gets them when only the save was refused, which DMM tells by a count', async () => {
		const { session, sync, rows } = await start();
		const save = vi.mocked(sync.save).getMockImplementation()!;
		vi.mocked(sync.save).mockImplementationOnce(async (identities, state) => (await save(identities.filter(({ service }) => service !== 'ad'), state), 1));
		await change(session);
		expect(rows['ad:ann'][`settings:${PREF}`]).toBe('old');
		session.schedulePush();
		await settle();
		bothNew(rows);
	});

	it('does not hold a removal against the others, where another device may have undone it', async () => {
		const { session, rows, refused } = await start();
		refused.add('ann-1');
		await change(session);
		rows['tb:ann']['pt:accessToken'] = '"ann-4"';
		session.schedulePush();
		await settle();
		expect(rows['tb:ann']['pt:accessToken']).toBe('"ann-4"');
	});

	it('keeps none of the others from saving when DMM cannot answer for it, and is tried again only so often', async () => {
		const { session, sync, rows } = await start();
		const restore = vi.mocked(sync.restore).getMockImplementation()!;
		vi.mocked(sync.restore).mockImplementation(async (identity) => {
			if (identity.service === 'oc') throw new Error('DMM answered 503 for the saved logins.');
			return restore(identity);
		});
		rows['oc:ann'] = { 'settings:unknown': '1' };
		await session.connect('oc', 'ann-5');
		await settle();
		expect(rows['tb:ann']['oc:apiKey']).toBe('"ann-5"');
		expect(rows['oc:ann']).toEqual({ 'settings:unknown': '1' });
		vi.mocked(sync.save).mockClear();
		await vi.advanceTimersByTimeAsync(24 * 3600_000);
		expect(vi.mocked(sync.save).mock.calls.length).toBeGreaterThan(1);
		expect(vi.mocked(sync.save).mock.calls.length).toBeLessThan(10);
		// It saves again as soon as something changes, and to all of them once DMM answers.
		vi.mocked(sync.restore).mockImplementation(restore);
		session.schedulePush();
		await settle();
		expect(rows['oc:ann']).toMatchObject({ 'settings:unknown': '1', 'ad:apiKey': '"ann-1"', 'oc:apiKey': '"ann-5"' });
	});
});

describe('what was changed here', () => {
	const PREF = 'defaultTorrentsFilter';

	it('is not undone by a login that comes back while DMM cannot answer for the others', async () => {
		const { rows, refused, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('ad', 'ann-1');
		await session.connect('tb', 'ann-2');
		await webPrefs.set(PREF, 'old');
		session.schedulePush();
		await settle();
		await session.disconnect('tb');
		await webPrefs.set(PREF, 'new');
		session.schedulePush();
		await settle();
		refused.add('ann-1');
		await session.connect('tb', 'ann-2');
		await settle();
		expect(webPrefs.get(PREF)).toBe('new');
		refused.clear();
		session.schedulePush();
		await settle();
		expect(webPrefs.get(PREF)).toBe('new');
		for (const row of [rows['ad:ann'], rows['tb:ann']]) expect(row[`settings:${PREF}`]).toBe('new');
	});

	/** An install from before accounts were told apart: 1080p was chosen here and saved, then 2160p on DMM web. */
	const older = async () => {
		const { rows, sync } = dmm();
		const kept = storage();
		const provider = api();
		await kept.set('rd', 'ann-1');
		const session = new LibrarySession(kept, provider, sync);
		await session.loadCredentials();
		await webPrefs.set(PREF, '1080p');
		session.schedulePush();
		await settle();
		const choose = () => void (rows['rd:ann'] = { ...rows['rd:ann'], [`settings:${PREF}`]: '2160p' });
		const holds = async (at: LibrarySession) => {
			at.schedulePush();
			await settle();
			expect([webPrefs.get(PREF), rows['rd:ann'][`settings:${PREF}`]]).toEqual(['2160p', '2160p']);
		};
		return { rows, sync, kept, provider, session, choose, holds };
	};
	it.each(['a restart', 'signing in to the same account again', 'a disconnect with put.io still there', 'another account in between'])('does not go over what DMM web changed since, on an older install after %s', async (what) => {
		const { sync, kept, provider, session, choose, holds } = await older();
		if (what === 'a restart') {
			await session.providerAccount('rd');
			await webPrefs.set('hideAnime', 'true');
			session.schedulePush();
			await settle();
			choose();
			const again = new LibrarySession(kept, provider, sync);
			await again.loadCredentials();
			return holds(again);
		}
		if (what === 'signing in to the same account again') {
			choose();
			await session.addAccount('rd', 'ann-2');
		} else if (what === 'a disconnect with put.io still there') {
			await session.connect('pt', 'ann-3');
			await settle();
			await session.disconnect('rd');
			choose();
			await session.connect('rd', 'ann-2');
		} else {
			await session.addAccount('rd', 'bob-1');
			await settle();
			choose();
			await session.switchAccount('rd', 'ann');
		}
		await holds(session);
	});
	it('still saves when whose login it is cannot be found out just now, once it can', async () => {
		const { rows, sync } = dmm();
		const kept = storage();
		await kept.set('rd', 'ann-1');
		const provider = api();
		const known = vi.mocked(provider.validateCredential).getMockImplementation()!;
		vi.mocked(provider.validateCredential).mockRejectedValue(new Error('Real-Debrid is down'));
		const session = new LibrarySession(kept, provider, sync);
		await session.loadCredentials();
		await session.connect('ad', 'ann-2').catch(() => undefined);
		await webPrefs.set(PREF, '1080p');
		session.schedulePush();
		await settle();
		expect(rows['rd:ann']).toBeUndefined();
		vi.mocked(provider.validateCredential).mockImplementation(known);
		await vi.advanceTimersByTimeAsync(20 * 60_000);
		expect(rows['rd:ann'][`settings:${PREF}`]).toBe('1080p');
		expect(JSON.parse((await kept.get('rd'))!)).toMatchObject({ token: 'ann-1', id: 'ann' });
	});

	it('is not undone by what an earlier missed save held', async () => {
		server();
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('ad', 'ann-1');
		await session.connect('tb', 'ann-2');
		await settle();
		const save = vi.mocked(sync.save).getMockImplementation()!;
		const adOnly = async (identities: SyncIdentity[], state: BrowserState) => (await save(identities.filter(({ service }) => service === 'ad'), state), 1);
		vi.mocked(sync.save).mockImplementationOnce(adOnly).mockImplementationOnce(adOnly);
		await session.easynews!.signIn('ann', 'right');
		await settle();
		await session.easynews!.signOut();
		await settle();
		await session.connect('oc', 'ann-3');
		await settle();
		expect(session.easynews!.username).toBeNull();
		for (const row of [rows['ad:ann'], rows['tb:ann'], rows['oc:ann']]) expect(row).toMatchObject({ 'oc:apiKey': '"ann-3"' });
		for (const row of [rows['ad:ann'], rows['tb:ann'], rows['oc:ann']]) expect(row['en:account']).toBeUndefined();
	});

	it('does not win over what another device saved behind a login this one kept up with', async () => {
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('ad', 'ann-1');
		await session.connect('tb', 'ann-2');
		await webPrefs.set(PREF, 'here');
		session.schedulePush();
		await settle();
		await session.disconnect('ad');
		await settle();
		rows['tb:ann'][`settings:${PREF}`] = 'there';
		await session.connect('ad', 'ann-1');
		await settle();
		expect(webPrefs.get(PREF)).toBe('there');
		for (const row of [rows['ad:ann'], rows['tb:ann']]) expect(row[`settings:${PREF}`]).toBe('there');
	});

	it('does not cost a login DMM could not answer for what only that one holds', async () => {
		const { rows, refused, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('ad', 'ann-1');
		await settle();
		rows['ad:ann']['settings:unknown'] = '1';
		refused.add('ann-1');
		await session.connect('tb', 'ann-2');
		await settle();
		refused.clear();
		session.schedulePush();
		await settle();
		for (const row of [rows['ad:ann'], rows['tb:ann']]) expect(row['settings:unknown']).toBe('1');
	});

	it('is in the save that was reading when it changed', async () => {
		server();
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('ad', 'ann-1');
		await session.easynews!.signIn('ann', 'right');
		await settle();
		await session.connect('tb', 'ann-2');
		await soon();
		// The save has read the first login and waits for the second.
		const restore = vi.mocked(sync.restore).getMockImplementation()!;
		let release = () => undefined as void;
		vi.mocked(sync.restore).mockImplementation(async (identity) => {
			if (identity.service === 'tb') await new Promise<void>((resolve) => (release = resolve));
			return restore(identity);
		});
		session.schedulePush(0);
		await soon();
		await session.easynews!.signOut();
		vi.mocked(sync.restore).mockImplementation(restore);
		release();
		await settle();
		for (const row of [rows['ad:ann'], rows['tb:ann']]) {
			expect(row['tb:apiKey']).toBe('"ann-2"');
			expect(row['en:account']).toBeUndefined();
		}
	});

	it('leaves an account taken out of the list out, also where only the others were told', async () => {
		const { rows, refused, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('ad', 'ann-1');
		await session.connect('pt', 'bob-1');
		await session.addAccount('pt', 'ann-3');
		await session.connect('tb', 'ann-2');
		await settle();
		expect(ids(rows['ad:ann'], 'pt')).toEqual(['bob']);
		refused.add('ann-1');
		await session.forgetAccount('pt', 'bob');
		await settle();
		expect(ids(rows['tb:ann'], 'pt')).toEqual([]);
		await session.disconnect('tb');
		refused.clear();
		await settle();
		expect(session.savedAccounts('pt')).toEqual([]);
		expect(ids(rows['ad:ann'], 'pt')).toEqual([]);
	});

	it('is still to be saved for the next person who chose the same as the last', async () => {
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('tb', 'ann-1');
		await settle();
		const release = holdNext(sync.save);
		await webPrefs.set(PREF, 'same');
		session.schedulePush(0);
		await soon();
		await session.disconnect('tb');
		await webPrefs.set(PREF, 'same');
		release();
		await soon();
		await session.connect('tb', 'bob-1');
		await settle();
		expect(rows['tb:bob'][`settings:${PREF}`]).toBe('same');
	});

	/** Runs of random changes, outages, sign-ins, sign-outs and restarts, over one to three logins. */
	it.each(Array.from({ length: 60 }, (_, seed) => seed + 1))('never returns to an older form, and reaches every login DMM can check (run %i)', async (seed) => {
		let random = seed * 7919;
		const below = (n: number) => ((random = (random * 48271) % 2147483647), random % n);
		server();
		// Behind each login is something this device does not know.
		const { rows, refused, sync } = dmm({ 'ad:ann': { 'settings:of-ad': '1' }, 'tb:ann': { 'settings:of-tb': '1' }, 'oc:ann': { 'settings:of-oc': '1' } });
		const answers = { ...sync };
		const awhile = () => new Promise((resolve) => setTimeout(resolve, below(5)));
		const down = new Set<string>();
		let saves: 'work' | 'fail' | 'fail late' | 'miss one' = 'work';
		const [restore, save] = [vi.mocked(answers.restore).getMockImplementation()!, vi.mocked(answers.save).getMockImplementation()!];
		sync.restore = async (identity) => {
			await awhile();
			if (down.has(identity.service)) throw new Error('503');
			return restore(identity);
		};
		sync.save = async (identities, state) => {
			await awhile();
			if (saves === 'fail') throw new Error('503');
			// DMM asks the providers again: one that went down since is passed over.
			const [missed] = saves === 'miss one' ? identities.slice(below(identities.length)) : [];
			const reached = identities.filter((identity) => identity !== missed && !down.has(identity.service) && !refused.has(`ann-${identity.service}`));
			if (reached.length === 0) throw new LoginNotAccepted('401');
			await save(reached, state);
			await awhile();
			if (saves === 'fail late') throw new Error('504');
			return reached.length;
		};
		const kept = storage();
		let session = new LibrarySession(kept, api(), sync);
		const services = ['ad', 'tb', 'oc'] as const;
		const want = { pref: '0', pt: null as string | null, en: null as string | null, on: new Set<ProviderId>(['ad']) };
		const story: string[] = [];
		let count = 0;
		const check = (when: string) => {
			const { connected } = session.snapshot();
			const now = { pref: webPrefs.get(PREF), pt: connected.pt, en: session.easynews!.username, on: services.filter((service) => connected[service]) };
			expect(now, `${when}\n${story.join('\n')}`).toEqual({ pref: want.pref, pt: want.pt !== null, en: want.en, on: services.filter((service) => want.on.has(service)) });
		};
		const checkRows = (which: readonly ProviderId[]) => {
			for (const service of which) {
				const row = rows[`${service}:ann`] ?? {};
				expect({ service, pref: row[`settings:${PREF}`], pt: row['pt:accessToken'], en: row['en:account'] }, story.join('\n')).toEqual({ service, pref: want.pref, pt: want.pt === null ? undefined : `"${want.pt}"`, en: want.en === null ? undefined : JSON.stringify({ username: want.en, password: 'right' }) });
				expect(row[`settings:of-${service}`], `${service}\n${story.join('\n')}`).toBe('1');
				for (const other of services) expect(Boolean(row[`${other}:apiKey`]), `${other} behind ${service}\n${story.join('\n')}`).toBe(want.on.has(other));
			}
		};
		await webPrefs.set(PREF, '0');
		await session.connect('ad', 'ann-ad');
		await settle();
		for (let step = 0; step < 25; step++) {
			const service = services[below(3)];
			const action = below(12);
			if (action < 2) {
				want.pref = String(++count);
				story.push(`pref ${want.pref}`);
				await webPrefs.set(PREF, want.pref);
				session.schedulePush();
			} else if (action === 2) {
				want.pt = want.pt === null ? `ann-${++count}` : null;
				story.push(`put.io ${want.pt}`);
				await (want.pt === null ? session.disconnect('pt') : session.connect('pt', want.pt));
			} else if (action === 3) {
				want.en = want.en === null ? `en${++count}` : null;
				story.push(`easynews ${want.en}`);
				await (want.en === null ? session.easynews!.signOut() : session.easynews!.signIn(want.en, 'right'));
			} else if (action < 6) {
				if (want.on.has(service) && want.on.size > 1) {
					story.push(`disconnect ${service}`);
					want.on.delete(service);
					await session.disconnect(service);
				} else {
					story.push(`connect ${service}`);
					want.on.add(service);
					await session.connect(service, `ann-${service}`);
				}
			} else if (action < 8) {
				const outage = below(2) ? down : refused;
				const name = outage === down ? service : `ann-${service}`;
				if (!outage.delete(name)) outage.add(name);
				story.push(`${outage === down ? '503' : '401'} ${outage.has(name) ? 'from' : 'over for'} ${service}`);
			} else if (action === 8) {
				saves = (['work', 'fail', 'fail late', 'miss one'] as const)[below(4)];
				story.push(`saves ${saves}`);
			} else if (action === 9) {
				story.push('restart');
				vi.clearAllTimers();
				session = new LibrarySession(kept, api(), sync);
				await session.loadCredentials();
				await session.easynews!.load();
			}
			// Sometimes the next thing happens before the save, or during it.
			const wait = [5000, 5000, 5000, below(20), 1990 + below(30)][below(5)];
			story.push(`wait ${wait}`);
			await vi.advanceTimersByTimeAsync(wait);
			check(`step ${step}`);
		}
		// Saves work again: whichever login DMM can check gets everything, at the latest with the retry.
		saves = 'work';
		story.push('saves work');
		await vi.advanceTimersByTimeAsync(3 * 24 * 3600_000);
		check('saves work');
		checkRows(services.filter((service) => want.on.has(service) && !down.has(service) && !refused.has(`ann-${service}`)));
		down.clear();
		refused.clear();
		story.push('all back');
		await vi.advanceTimersByTimeAsync(3 * 24 * 3600_000);
		check('all back');
		checkRows(services.filter((service) => want.on.has(service)));
	});
});

describe('a save answered after the account changed', () => {
	it('does not replace the saved accounts of the new one', async () => {
		const cat = { id: 'cat', label: 'cat', keys: { 'tb:apiKey': '"cat-1"' }, savedAt: 1 };
		const { sync } = dmm({ 'tb:bob': { 'tb:apiKey': '"bob-1"', 'dmm:accounts:tb': JSON.stringify([cat]) } });
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('pt', 'ann-1');
		await session.connect('tb', 'ann-1');
		await settle();
		const release = holdNext(sync.save);
		session.schedulePush(0);
		await soon();
		await session.disconnect('tb');
		await session.connect('tb', 'bob-1');
		await soon();
		expect(session.savedAccounts('tb').map(({ id }) => id)).toEqual(['cat']);
		release();
		await soon();
		expect(session.savedAccounts('tb').map(({ id }) => id)).toEqual(['cat']);
	});
});

describe('the credential kept on the device', () => {
	/** Holds one write of a login back until told to let it land. */
	const slowly = (kept: CredentialStorage, part: string) => {
		const set = kept.set;
		let release = () => undefined as void;
		kept.set = async (provider, token) => {
			if (token.includes(part)) await new Promise<void>((resolve) => (release = resolve));
			await set(provider, token);
		};
		return () => release();
	};
	const cat = JSON.stringify([{ id: 'cat', label: 'cat', keys: { 'tb:apiKey': '"cat-1"' }, savedAt: 1 }]);

	it('is none after signing out, even of a switch another failed sign-in had called off', async () => {
		const kept = storage();
		const session = new LibrarySession(kept, api(), dmm({ 'rd:ann': { 'rd:accessToken': '"ann-1"', 'dmm:accounts:tb': cat } }).sync);
		await session.connect('rd', 'ann-1');
		await settle();
		const release = slowly(kept, 'cat-1');
		const outcome = expect(session.switchAccount('tb', 'cat')).rejects.toThrow('cancelled');
		await soon();
		await expect(session.connect('tb', 'bad')).rejects.toThrow('bad token');
		await session.disconnect('rd');
		release();
		await outcome;
		await settle();
		expect(await kept.get('tb')).toBeNull();
	});

	const switching = async (kept: CredentialStorage) => {
		const session = new LibrarySession(kept, api(), dmm().sync);
		await session.connect('ad', 'ann-9');
		await session.connect('tb', 'ann-1');
		await settle();
		// The write that parks Ann fails, late.
		let fail = () => undefined as void;
		vi.mocked(setItemAsync).mockImplementation(async (key, value) => {
			if (key === 'dmm.library.accounts' && value.includes('"ann":{')) await new Promise<void>((_, reject) => (fail = () => reject(new Error('store full'))));
			else await new Promise((resolve) => setTimeout(resolve, 5));
			store.set(key, value);
		});
		const outcome = expect(session.addAccount('tb', 'bob-1')).rejects.toThrow();
		await soon();
		return { session, outcome, fail: () => fail() };
	};
	afterEach(() => void vi.mocked(setItemAsync).mockImplementation(async (key, value) => void store.set(key, value)));

	it('stays gone when the account was disconnected while a switch from it failed', async () => {
		const kept = storage();
		const { session, outcome, fail } = await switching(kept);
		// Whatever is cleaned up after it takes its time, and Ann is disconnected meanwhile.
		fail();
		await vi.advanceTimersByTimeAsync(0);
		const gone = session.disconnect('tb');
		await settle();
		await Promise.all([gone, outcome]);
		expect(session.snapshot().connected.tb).toBe(false);
		expect(await kept.get('tb')).toBeNull();
	});

	it('stays parked when a save comes in the middle of a switch', async () => {
		const kept = storage();
		const { rows, sync } = dmm();
		const session = new LibrarySession(kept, api(), sync);
		await session.connect('tb', 'ann-1');
		await settle();
		const release = slowly(kept, 'bob-1');
		const switched = session.addAccount('tb', 'bob-1');
		await soon();
		session.schedulePush(0);
		await soon();
		// Nor is she saved as parked while she is still the one signed in.
		expect(ids(rows['tb:ann'], 'tb')).toEqual([]);
		release();
		await switched;
		expect(session.savedAccounts('tb').map(({ id }) => id)).toEqual(['ann']);
		await settle();
		expect(ids(rows['tb:bob'], 'tb')).toEqual(['ann']);
	});

	it('parks the account once when a second switch overtakes the one parking it', async () => {
		const kept = storage();
		const release = slowly(kept, 'bob-1');
		const session = new LibrarySession(kept, api(), dmm().sync);
		await session.connect('tb', 'ann-1');
		await settle();
		const first = expect(session.addAccount('tb', 'bob-1')).rejects.toThrow('cancelled');
		await soon();
		const second = session.addAccount('tb', 'cat-1');
		await soon();
		release();
		await Promise.all([first, second]);
		expect(session.snapshot().labels.tb).toBe('cat@example.com');
		expect(session.savedAccounts('tb').map(({ id }) => id)).toEqual(['ann']);
		expect(await kept.get('tb')).toContain('cat-1');
	});

	it('is still the old account when a switch failed as the DMM server changed', async () => {
		const kept = storage();
		const { session, outcome, fail } = await switching(kept);
		setDmmOrigin('http://192.168.1.5:3000');
		fail();
		await settle();
		await outcome;
		expect(session.snapshot().labels.tb).toBe('ann@example.com');
		expect(await kept.get('tb')).toContain('ann-1');
		expect(session.savedAccounts('tb')).toEqual([]);
	});

	it('is the renewed one when a failed sign-in came in between', async () => {
		const kept = storage();
		await kept.set('dl', JSON.stringify({ token: 'ann-old', refresh: 'once', id: 'ann', expiresAt: 1 }));
		const provider = api();
		const session = new LibrarySession(kept, provider, dmm().sync);
		await session.loadCredentials();
		vi.mocked(provider.renewCredential).mockImplementation(async (_provider, credential) => ({ ...credential, token: 'ann-new', refresh: 'twice', expiresAt: Date.now() + 24 * 3600_000 }));
		const release = holdNext(provider.renewCredential);
		const token = session.providerToken('dl');
		await soon();
		await expect(session.connect('dl', 'bad')).rejects.toThrow('bad token');
		release();
		// Debrid-Link's refresh token worked once: the old one is dead by now.
		expect(await token).toBe('ann-new');
		expect(await kept.get('dl')).toContain('twice');
		expect(provider.renewCredential).toHaveBeenCalledTimes(1);
	});

	it('parks the renewed login when a switch overtakes the renewal', async () => {
		const provider = api();
		const session = new LibrarySession(storage(), provider, dmm().sync);
		await session.connect('dl', { token: 'ann-old', refresh: 'once', expiresAt: Date.now() + 24 * 3600_000 });
		await settle();
		const checking = holdNext(provider.validateCredential);
		const switched = session.addAccount('dl', { token: 'bob-1', refresh: 'bob', expiresAt: Date.now() + 48 * 3600_000 });
		await soon();
		vi.mocked(provider.renewCredential).mockImplementation(async (_provider, credential) => ({ ...credential, token: 'ann-new', refresh: 'twice', expiresAt: Date.now() + 24 * 3600_000 }));
		const release = holdNext(provider.renewCredential);
		await vi.advanceTimersByTimeAsync(24 * 3600_000);
		void session.providerToken('dl');
		await soon();
		checking();
		await soon();
		release();
		await switched;
		expect(session.snapshot().labels.dl).toBe('bob@example.com');
		expect(session.savedAccounts('dl')[0].keys['dl:refreshToken']).toBe('"twice"');
	});
});

describe('a switch and the library', () => {
	it('puts the old account back when it could not be kept', async () => {
		const kept = storage();
		const session = new LibrarySession(kept, api(), dmm().sync);
		await session.connect('tb', 'ann-1');
		await session.refreshProvider('tb');
		await settle();
		vi.mocked(setItemAsync).mockRejectedValueOnce(new Error('store full'));
		await expect(session.addAccount('tb', 'bob-1')).rejects.toThrow('store full');
		await settle();
		const { labels, items } = session.snapshot();
		expect([labels.tb, items.map((item) => item.title), session.savedAccounts('tb')]).toEqual(['ann@example.com', ['ann-1'], []]);
		expect(await kept.get('tb')).toContain('ann-1');
	});

	it('never shows the rows of one account under the name of the other', async () => {
		const session = new LibrarySession(storage(), api(), dmm().sync);
		await session.connect('tb', 'ann-1');
		await session.refreshProvider('tb');
		const seen = new Set<string>();
		session.subscribe(() => {
			const { labels, items } = session.snapshot();
			for (const item of items) seen.add(`${labels.tb} ${item.title}`);
		});
		await session.addAccount('tb', 'bob-1');
		await session.refreshProvider('tb');
		expect([...seen]).toEqual(['bob@example.com bob-1']);
	});

	it('goes on deleting with no login but the one the rows are of', async () => {
		const provider = api();
		const session = new LibrarySession(storage(), provider, dmm().sync);
		await session.connect('tb', 'ann-1');
		vi.mocked(provider.deleteLibraryItem).mockImplementation(async () => new Promise((resolve) => setTimeout(resolve, 100)));
		const deleting = session.bulk('delete', Array.from({ length: 6 }, (_, index) => ({ id: `tb:${index}`, provider: 'tb', title: 'x' }) as never));
		await soon();
		await session.addAccount('tb', 'bob-1');
		await vi.advanceTimersByTimeAsync(300);
		expect((await deleting).failed).toHaveLength(2);
		expect(new Set(vi.mocked(provider.deleteLibraryItem).mock.calls.map(([, token]) => token))).toEqual(new Set(['ann-1']));
	});
});

describe('Easynews', () => {
	it('keeps a login only once Easynews took it, saves it as DMM web does, and searches with it', async () => {
		const calls = server();
		const { rows, sync } = dmm();
		const session = new LibrarySession(storage(), api(), sync);
		await session.connect('tb', 'ann-1');
		await expect(session.easynews!.signIn('ann', 'wrong')).rejects.toThrow('rejected the username or password');
		expect(session.easynews!.username).toBeNull();
		await expect(session.easynews!.search({ title: 'X' })).rejects.toThrow('Sign in to Easynews');
		await session.easynews!.signIn('ann', 'right');
		await settle();
		expect(JSON.parse(rows['tb:ann']['en:account'])).toEqual({ username: 'ann', password: 'right' });
		const [result] = await session.easynews!.search({ title: 'Severance', seasonNum: 2, countries: ['US'] });
		expect(calls.at(-1)).toEqual({ path: '/api/easynews/search', body: { title: 'Severance', seasonNum: 2, countries: ['US'], username: 'ann', password: 'right' } });
		expect(await session.easynews!.link(result)).toBe('https://dl.example.com/x');
		expect(calls.at(-1)?.body).toEqual({ path: 'a.mkv/b.mkv', username: 'ann', password: 'right' });
		await session.easynews!.signOut();
		await settle();
		expect(rows['tb:ann']['en:account']).toBeUndefined();
	});

	it('takes a password changed on DMM web, but not one older than a sign-in here, nor one signed out here', async () => {
		const saved = (password: string) => ({ 'en:account': JSON.stringify({ username: 'ann', password }) });
		const send = vi.fn(async () => ({ status: 200, data: { ok: true } }));
		const account = new EasynewsAccount(() => undefined, send);
		await account.signIn('ann', 'new');
		await account.adopt(saved('old'));
		expect(account.state()).toEqual(saved('new'));
		await account.saved(account.state());
		expect(account.state()).toEqual({});
		await account.adopt(saved('newer'));
		await account.search({ title: 'X' });
		expect(send).toHaveBeenLastCalledWith('/api/easynews/search', { title: 'X', username: 'ann', password: 'newer' });
		await account.signOut();
		await account.adopt(saved('newer'));
		expect(account.username).toBeNull();
	});
});

