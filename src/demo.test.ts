import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('expo-secure-store', () => ({ getItemAsync: vi.fn(async () => null), setItemAsync: vi.fn(), deleteItemAsync: vi.fn() }));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

vi.mock('expo-file-system', () => ({ File: class {}, Paths: {} }));

import { playbackKey } from './playback';
import { groupTitles } from './titles';
import { historyFor, libraryHistory, TRACKERS } from './watched';
import { demoIdentification, DEMO_KEY, resetDemo, typedKeyRefusal, withDemo } from './demo';
import type { ProviderId } from './model';
import { LibrarySession, type SessionApi } from './session';
import type { CredentialStorage } from './storage';
import { identitiesFor, stateFromApp, type BrowserStateApi } from './sync';

const storage = (): CredentialStorage => {
	const values = new Map<ProviderId, string>();
	return {
		get: async (provider) => values.get(provider) ?? null,
		set: async (provider, token) => void values.set(provider, token),
		remove: async (provider) => void values.delete(provider),
	};
};

// Any provider call fails the test: the demo key must never leave the device.
const providers = new Proxy({}, { get: (_target, name) => vi.fn(async () => { throw new Error(`provider called: ${String(name)}`); }) }) as SessionApi;
const sync = (): BrowserStateApi => ({ restore: vi.fn(async () => null), save: vi.fn(async () => undefined) });

afterEach(resetDemo);

describe('the demo library reviewers sign in with', () => {
	it('signs in with the key on any provider, without calling one, and lists the open movies', async () => {
		const dmm = sync();
		const session = new LibrarySession(storage(), withDemo(providers), dmm);
		await session.connect('tb', ` ${DEMO_KEY.toUpperCase()} `);
		await session.refreshAll();

		const { items, labels } = session.snapshot();
		expect(labels.tb).toBe('Demo library');
		expect(items.map((item) => item.title)).toEqual(['Tears of Steel (2012) 1080p', 'Sintel (2010) 2K', 'Big Buck Bunny (2008) 720p', 'Cosmos Laundromat (2015)']);
		expect(dmm.restore).not.toHaveBeenCalled();
		expect(dmm.save).not.toHaveBeenCalled();
	});

	it('opens only from its button on Apple platforms, where a key to know would be a hidden way in', () => {
		expect(typedKeyRefusal('ios', ` ${DEMO_KEY.toUpperCase()} `)).toContain('Try the demo library');
		expect(typedKeyRefusal('ios', 'a-real-key')).toBeNull();
		// Google Play's review types it (docs/store/review.md).
		expect(typedKeyRefusal('android', DEMO_KEY)).toBeNull();
	});

	it('plays a real file and refuses the one still downloading', async () => {
		const session = new LibrarySession(storage(), withDemo(providers), null);
		await session.connect('tb', DEMO_KEY);
		await session.refreshAll();
		const [tears, , , cosmos] = session.snapshot().items;

		expect(await session.openFile('tb', tears, '1')).toBe('https://archive.org/download/Tears-of-Steel/tears_of_steel_1080p.mp4');
		await expect(session.openFile('tb', cosmos, '1')).rejects.toThrow('still downloading');
	});

	it('takes adds and deletes for the rest of the session', async () => {
		const session = new LibrarySession(storage(), withDemo(providers), null);
		await session.connect('rd', DEMO_KEY);
		await session.refreshAll();
		await session.add('rd', 'magnet:?xt=urn:btih:dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c&dn=Big+Buck+Bunny');
		await session.remove('rd', 'rd:demo2');

		const titles = session.snapshot().items.map((item) => `${item.title} ${item.serviceStatus}`);
		expect(titles).toContain('Big Buck Bunny queued (demo)');
		expect(titles.some((title) => title.startsWith('Sintel'))).toBe(false);
	});

	it('keeps the key out of DMM sync and the browser handoff', () => {
		const credentials = { tb: { token: DEMO_KEY }, pm: { token: 'pm-key' } };

		expect(identitiesFor(credentials)).toEqual([{ service: 'pm', apiKey: 'pm-key' }]);
		expect(stateFromApp(credentials, {})).toEqual({ 'pm:apiKey': '"pm-key"' });
	});

	it('passes every other key to its provider', async () => {
		const listLibrary = vi.fn(async () => []);
		await withDemo({ ...providers, listLibrary } as SessionApi).listLibrary('rd', 'real-token');
		expect(listLibrary).toHaveBeenCalledWith('rd', 'real-token', undefined);
		const reinsertItem = vi.fn(async () => undefined);
		const item = { id: 'rd:1' } as never;
		await withDemo({ ...providers, reinsertItem } as SessionApi).reinsertItem('real-token', item, ['1'], undefined, true);
		expect(reinsertItem).toHaveBeenCalledWith('real-token', item, ['1'], undefined, true);
	});
});

describe('demo watch history', () => {
	it('keeps finished films and manual marks out of both tracker queues, even when a real library has the same film', async () => {
		const session = new LibrarySession(storage(), withDemo(providers), sync());
		await session.connect('tb', DEMO_KEY);
		await session.refreshAll();
		const [film] = session.snapshot().items;
		const ref = { imdbId: demoIdentification(film.hash)!.imdbId };
		const file = film.files[0];
		const sample = historyFor([film]);
		const copy = { ...film, demo: false };
		const real = historyFor([copy]);
		await sample.playback.record(playbackKey(film, file), 90_000, 100_000, { ...ref, kind: 'movie', name: file.name });
		await vi.waitFor(() => expect(sample.watched.watchedAt(ref)).toBeDefined());
		for (const tracker of TRACKERS) expect(real.watched.pending(tracker)).toEqual([]);
		await sample.watched.set([ref], false);
		await sample.watched.set([ref], true);
		for (const tracker of TRACKERS) expect(real.watched.pending(tracker)).toEqual([]);
		expect(real.playback.get(playbackKey(film, file))).toBeUndefined();
		expect(real.watched.watchedAt(ref)).toBeUndefined();

		const library = (items: typeof film[]) => libraryHistory(groupTitles(items, (item) => demoIdentification(item.hash)).titles);
		expect(library([film]).marks).toMatchObject([ref]);
		expect(library([film]).entries).toHaveLength(1);
		expect(library([copy]).marks).toEqual([]);
		expect(library([film, copy]).entries).toEqual([]);
		expect(historyFor([film, copy])).toBe(real);
		await real.watched.set([ref], true);
		for (const tracker of TRACKERS) expect(real.watched.pending(tracker)).toMatchObject([ref]);
	});
});
