import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({ getItemAsync: vi.fn(async () => null), setItemAsync: vi.fn(), deleteItemAsync: vi.fn() }));
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '1.4.0' } } }));
vi.mock('expo-file-system', () => ({ File: class {}, Paths: {} }));

import { editList, editSimklCustomList, holds, listChoices, simklCustomList, simklCustomLists, traktCollection } from './listEdits';
import type { ListEntry, TrackerList } from './lists';
import { SIMKL } from './simklSync';
import { TRAKT, TrackerSync, type TrackerApi, type TraktReply } from './trackerSync';
import { WatchStore } from './watched';
import custom from './test/fixtures/simkl-custom-lists-2026-09-16.json';
import settings from './test/fixtures/simkl-users-settings-2026-11-12.json';
import simklActivities from './test/fixtures/simkl-activities-lists-2026-11-12.json';
import simklItems from './test/fixtures/simkl-all-items-lists-2026-11-12.json';
import removed from './test/fixtures/simkl-history-remove-2026-11-12.json';
import watchedMovies from './test/fixtures/trakt-watched-movies-p1-2026-11-09.json';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const FILM: ListEntry = { imdbId: 'tt1254207', kind: 'movie', title: 'Big Buck Bunny', year: 2008 };
const SHOW: ListEntry = { imdbId: 'tt0103558', kind: 'tv', title: 'Sightings' };
const memory = (initial: unknown) => {
	let text: string | null = JSON.stringify(initial);
	return { read: async () => text, write: async (next: string) => void (text = next) };
};
const ok = (data: unknown, status = 200): TraktReply => ({ status, data });

/** A connected tracker answering by "METHOD path" (no query). */
function tracker(api: TrackerApi, routes: Record<string, TraktReply>, lists: TrackerList[] = [], readOnly = false) {
	const calls: { method: string; path: string; body?: any }[] = [];
	const account = { login: {}, readOnly, token: async () => 'TOKEN', subscribe: () => () => undefined };
	const http = async (method: string, path: string, _token: string, body?: unknown) => {
		calls.push({ method, path, body });
		return routes[`${method} ${path.split('?')[0]}`] ?? { status: 404, data: null };
	};
	const store = memory({ joined: true, lists, playback: {}, unsent: {}, drops: [] });
	const sync = new TrackerSync(account, new WatchStore(memory({}), () => NOW), () => false, store, http, () => NOW, async () => undefined, api);
	return { sync, calls, posts: () => calls.filter((call) => call.method === 'POST').map(({ path, body }) => [path, body]) };
}
const list = (id: string, kind: TrackerList['kind'], items: ListEntry[] = []): TrackerList => ({ id, name: id, kind, items, updatedAt: 'then' });

describe("Trakt's lists", () => {
	const added = ok({ added: { movies: 1, shows: 0 }, existing: { movies: 0, shows: 0 }, not_found: { movies: [], shows: [] } }, 201);

	it('puts a film on the watchlist and a show on an own list, first and last as Trakt orders them, and takes them off', async () => {
		const { sync, posts } = tracker(TRAKT, { 'POST /sync/watchlist': added, 'POST /users/me/lists/7/items': added, 'POST /sync/watchlist/remove': ok({ deleted: { movies: 1 }, not_found: {} }) }, [list('watchlist', 'watchlist', [SHOW]), list('7', 'own', [FILM])]);
		await sync.load();
		await editList(sync, sync.lists()[0], FILM, true, false, NOW);
		await editList(sync, sync.lists()[1], SHOW, true, false, NOW);
		expect(sync.lists().map((one) => one.items.map((item) => item.imdbId))).toEqual([[FILM.imdbId, SHOW.imdbId], [FILM.imdbId, SHOW.imdbId]]);
		// Without its change time the list is read again by the next sync.
		expect(sync.lists()[1].updatedAt).toBeUndefined();
		await editList(sync, sync.lists()[0], FILM, false);
		expect(holds(sync.lists()[0], FILM.imdbId)).toBe(false);
		expect(posts()).toEqual([
			['/sync/watchlist', { movies: [{ ids: { imdb: FILM.imdbId } }] }],
			['/users/me/lists/7/items', { shows: [{ ids: { imdb: SHOW.imdbId } }] }],
			['/sync/watchlist/remove', { movies: [{ ids: { imdb: FILM.imdbId } }] }],
		]);
	});

	it('changes nothing here when Trakt refuses, does not know the title, or cannot be reached', async () => {
		const at = async (reply: TraktReply | undefined) => {
			const { sync } = tracker(TRAKT, reply ? { 'POST /sync/watchlist': reply } : {}, [list('watchlist', 'watchlist')]);
			await sync.load();
			const error = await editList(sync, sync.lists()[0], FILM, true).then(() => '', (caught: Error) => caught.message);
			expect(sync.lists()[0].items).toEqual([]);
			return error;
		};
		expect(await at({ status: 420, data: null })).toContain('full');
		expect(await at(ok({ added: {}, not_found: { movies: [{ ids: { imdb: FILM.imdbId } }], shows: [] } }, 201))).toBe('Trakt does not know this title.');
		expect(await at(undefined)).toBe('This list is gone.');
	});

	it('offers the watchlist and own lists, never a liked one', () => {
		const { sync } = tracker(TRAKT, {});
		const lists = [list('watchlist', 'watchlist'), list('7', 'own'), list('8', 'liked')];
		expect(listChoices({ ...sync, api: TRAKT, account: {}, lists: () => lists }, FILM.imdbId).lists.map((one) => one.id)).toEqual(['watchlist', '7']);
	});

	it('reads the collection, films and shows together, newest first', async () => {
		// Trakt's rows as captured from /sync/watched, with the date the collection carries instead.
		const film = watchedMovies.slice(0, 2).map((row, index) => ({ movie: row.movie, collected_at: `2026-0${index + 1}-01T00:00:00.000Z` }));
		const show = { show: { title: 'Sightings', year: 1992, ids: { imdb: SHOW.imdbId } }, last_collected_at: '2026-01-15T00:00:00.000Z' };
		const { sync } = tracker(TRAKT, { 'GET /sync/collection/movies': ok(film), 'GET /sync/collection/shows': ok([show]) });
		expect((await traktCollection(sync)).map((item) => item.imdbId)).toEqual([film[1].movie.ids.imdb, SHOW.imdbId, film[0].movie.ids.imdb]);
		await expect(traktCollection(tracker(TRAKT, { 'GET /sync/collection/movies': { status: 423, data: null } }).sync)).rejects.toThrow('locked');
	});
});

describe("Simkl's Plan to Watch", () => {
	const reads = { 'GET /sync/activities': ok(simklActivities.body), 'GET /sync/all-items': ok(simklItems.body), 'GET /sync/playback': ok([]) };
	const statusOf = (name: string) => {
		const rows = [...(simklItems.body.movies ?? []).map((row: any) => ({ ...row, kind: 'movie' })), ...(simklItems.body.shows ?? []).map((row: any) => ({ ...row, kind: 'tv' }))];
		const row = rows.find((one) => one.status === name);
		const media = row?.movie ?? row?.show;
		return { imdbId: media.ids.imdb, kind: row.kind, title: media.title } as ListEntry;
	};

	it('adds with add-to-list, and removes a title still on it', async () => {
		const { sync, posts } = tracker(SIMKL, { ...reads, 'POST /sync/add-to-list': ok({ added: { movies: [{}], shows: [] }, not_found: { movies: [], shows: [] } }, 201), 'POST /sync/history/remove': ok({ deleted: removed.body.deleted, not_found: { movies: [], shows: [], episodes: [] } }, 201) });
		const plan = () => listChoices(sync, 'tt0000001').lists[0];
		const planned = statusOf('plantowatch');
		const fresh: ListEntry = { imdbId: 'tt9999991', kind: 'tv', title: 'New' };
		await editList(sync, plan(), fresh, true);
		expect(holds(plan(), fresh.imdbId)).toBe(true);
		await editList(sync, plan(), planned, false);
		expect(holds(plan(), planned.imdbId)).toBe(false);
		expect(posts().map(([path]) => path)).toEqual(['/sync/add-to-list', '/sync/history/remove']);
		expect(posts()[0][1]).toEqual({ shows: [{ to: 'plantowatch', ids: { imdb: fresh.imdbId } }] });
	});

	it('never removes a title Simkl has since filed as completed, one with watched history, or when Simkl cannot be read', async () => {
		const completed = statusOf('completed');
		// What this device last read still had it on Plan to Watch.
		const stale = tracker(SIMKL, reads, [list('plantowatch', 'watchlist', [completed])]);
		await stale.sync.load();
		await expect(editList(stale.sync, stale.sync.lists()[0], completed, false)).rejects.toThrow('Completed');
		const seen = tracker(SIMKL, reads);
		await expect(editList(seen.sync, list('plantowatch', 'watchlist'), statusOf('plantowatch'), false, true)).rejects.toThrow('erase its watched history');
		const down = tracker(SIMKL, {}, [list('plantowatch', 'watchlist', [FILM])]);
		await expect(editList(down.sync, list('plantowatch', 'watchlist'), FILM, false)).rejects.toThrow('nothing was changed');
		for (const { posts } of [stale, seen, down]) expect(posts()).toEqual([]);
	});

	it('shows the status of a title filed elsewhere instead of offering Plan to Watch, and nothing on a read-only login', () => {
		const lists = [list('completed', 'status', [FILM])];
		const at = { api: SIMKL, account: {}, lists: () => lists };
		expect(listChoices(at, FILM.imdbId)).toEqual({ lists: [], status: 'completed' });
		expect(listChoices(at, SHOW.imdbId).lists.map((one) => one.id)).toEqual(['plantowatch']);
		expect(listChoices({ ...at, account: { readOnly: true } }, SHOW.imdbId)).toEqual({ lists: [] });
	});
});

describe("Simkl's custom lists", () => {
	const user = settings.body.account.id;
	const at = (routes: Record<string, TraktReply>) => tracker(SIMKL, { 'GET /users/settings': ok(settings.body), ...routes });

	it('reads the lists of the signed-in user, their own ones editable', async () => {
		const owned = { ...custom.userLists, lists: custom.userLists.lists.map((one, index) => (index ? one : { ...one, user: { ...one.user, id: user } })) };
		const { sync, calls } = at({ [`GET /lists/user/${user}`]: ok(owned) });
		expect(await simklCustomLists(sync)).toEqual([
			{ id: 216282, name: 'Regular TV list', count: 2, media: 'tv', canAdd: true, canRemove: true },
			{ id: 76609, name: 'Best Mindfucks (Anime)', count: 222, media: 'anime', canAdd: false, canRemove: false, owner: 'SIMKL' },
		]);
		expect(calls.at(-1)!.path).toContain('followed=true&collaborants=true&page=1&limit=500');
	});

	it('takes permissions over ownership, and offers no edits of lists Simkl fills itself', async () => {
		const [one] = custom.userLists.lists;
		const { sync } = at({ [`GET /lists/user/${user}`]: ok({ lists: [{ ...one, role: 'collaborator', permissions: ['add'] }, { ...one, role: 'owner', permissions: ['full'], type: 'recommendations' }] }) });
		expect((await simklCustomLists(sync)).map(({ canAdd, canRemove }) => [canAdd, canRemove])).toEqual([[true, false], [false, false]]);
	});

	it('reads one list, counting titles without an IMDb id; the 200 a free account gets is a refusal', async () => {
		const [item] = custom.listItems.items;
		const items = [item, { ...item, type: 'movie', ids: { simkl_id: 1, slug: 'x' } }];
		expect(await simklCustomList(at({ 'GET /lists/216324': ok({ ...custom.listItems, items }) }).sync, 216324)).toEqual({ items: [{ imdbId: 'tt4574334', kind: 'tv', title: 'Stranger Things', year: 2016 }], unlinked: 1, owner: 8199460 });
		await expect(simklCustomList(at({ 'GET /lists/1': ok(custom.premiumOnly) }).sync, 1)).rejects.toThrow('PRO and VIP');
		await expect(simklCustomList(at({ 'GET /lists/1': { status: 403, data: custom.privateList } }).sync, 1)).rejects.toThrow('private');
	});

	// The answers are the examples in Simkl's API reference (add-list-items, remove-list-items, December 2026).
	it('adds and removes a title, and says when the list takes another kind', async () => {
		const good = at({ 'POST /lists/5/items': ok({ added: 1, updated: 0, existing: 0, not_found: [], wrong_type: [] }, 201), 'POST /lists/5/items/remove': ok({ deleted: 0, not_found: [{ ids: { simkl: 999999999 } }] }) });
		await editSimklCustomList(good.sync, 5, FILM, true);
		await editSimklCustomList(good.sync, 5, FILM, false);
		expect(good.posts()).toEqual([['/lists/5/items', { movies: [{ ids: { imdb: FILM.imdbId } }] }], ['/lists/5/items/remove', { movies: [{ ids: { imdb: FILM.imdbId } }] }]]);
		const answer = (data: object) => editSimklCustomList(at({ 'POST /lists/5/items': ok(data) }).sync, 5, SHOW, true);
		await expect(answer({ added: 0, not_found: [], wrong_type: [{ ids: { simkl: 17465 }, type: 'tv' }] })).rejects.toThrow('another kind');
		await expect(answer({ added: 0, not_found: [{ ids: { simkl: 999999999 } }], wrong_type: [] })).rejects.toThrow('does not know');
	});
});
