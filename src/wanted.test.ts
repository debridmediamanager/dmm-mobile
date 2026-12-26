import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));

import type { DmmFetch } from './dmmCall';
import { bytesAsBlob, followSummary, importSummary, isWanted, lastRead, needsSimklLink, needsSimklOnDmm, seasonsLabel, shownItems, simklListUrl, toggled, traktListUrl, unreadWarning, wantedApi, wantLabel, type WantedItem } from './wanted';
import { wantedUnread } from './web/utils/wantedUnread';
import { deflatedZipMember } from './web/utils/zipEntry';

// Contracts and cases from dmm 04ee3a5d: src/pages/api/wanted, src/components/WantedButton.test.tsx and src/test/pages/wanted.client.test.tsx.
const stored = (seasons: number[] | null, except?: number[], over: Partial<WantedItem> = {}): WantedItem => ({ id: 'x', imdbId: 'tt0115082', kind: 'show', title: '3rd Rock', seasons, ...(except ? { except } : {}), createdAt: '2026-10-24T10:00:00Z', fulfilledAt: null, fulfilled: null, lastPolledAt: null, ...over });

function server(status: number, body: unknown) {
	const calls: { url: string; method: string; headers: Record<string, string>; body: any }[] = [];
	const fetcher: DmmFetch = async (url, init) => (calls.push({ url: url.replace(/^https?:\/\/[^/]+/, ''), method: init?.method ?? 'GET', headers: init?.headers ?? {}, body: init?.body }), { status, json: async () => body });
	return { calls, api: wantedApi(async () => 'signed', fetcher) };
}

describe('the button', () => {
	it("adds a season beside the show's others and takes one off", () => {
		expect(toggled(stored([1]), 'show', 3)).toEqual({ seasons: [1, 3] });
		expect(toggled(stored([1, 3]), 'show', 3)).toEqual({ seasons: [1] });
		expect(toggled(null, 'show', 3)).toEqual({ seasons: [3] });
	});

	it('removes the show with its last season, a film and a show wanted whole', () => {
		expect(toggled(stored([3]), 'show', 3)).toEqual({ delete: true });
		expect(toggled(stored(null), 'show')).toEqual({ delete: true });
		expect(toggled(stored(null, undefined, { kind: 'movie' }), 'movie')).toEqual({ delete: true });
		expect(toggled(null, 'movie')).toEqual({ seasons: null });
	});

	it('leaves one season out of a show wanted whole, and puts it back', () => {
		expect(toggled(stored(null, [3]), 'show', 1)).toEqual({ seasons: null, except: [1, 3] });
		expect(toggled(stored(null, [1, 2]), 'show', 2)).toEqual({ seasons: null, except: [1] });
		// Not every season any more: the whole-show button wants them all again.
		expect(isWanted(stored(null, [1]), 'show')).toBe(false);
		expect(toggled(stored(null, [1]), 'show')).toEqual({ seasons: null });
		expect(toggled(stored([1]), 'show')).toEqual({ seasons: null });
	});

	it('names what it wants', () => {
		expect([wantLabel(true, 'movie'), wantLabel(false, 'show'), wantLabel(true, 'show'), wantLabel(false, 'show', 3), wantLabel(true, 'show', 3)]).toEqual(['Wanted', 'Want all seasons', 'Wanted: all seasons', 'Want S3', 'Wanted: S3']);
	});
});

describe('the routes', () => {
	it('sends the sponsor token, and asks nothing without one', async () => {
		const { calls, api } = server(200, { items: [stored([1])], lastPolledAt: null });
		expect((await api.one('tt0115082'))?.seasons).toEqual([1]);
		expect(calls[0]).toMatchObject({ url: '/api/wanted?imdbId=tt0115082', headers: { 'x-dmm-sponsor': 'signed' } });
		const fetcher = vi.fn();
		await expect(wantedApi(async () => null, fetcher).list()).rejects.toThrow('no active sponsorship');
		expect(fetcher).not.toHaveBeenCalled();
	});

	it('passes on what the zurg says it takes', async () => {
		expect((await server(200, { items: [], lastPolledAt: null, takes: ['torrent'] }).api.list()).takes).toEqual(['torrent']);
		expect((await server(200, { items: [], lastPolledAt: null, takes: null }).api.list()).takes).toBeNull();
		expect((await server(200, { items: [] }).api.list()).takes).toBeNull();
	});

	it('changes, removes one and removes several', async () => {
		const { calls, api } = server(200, { item: stored([1, 3]) });
		const title = { imdbId: 'tt0115082', kind: 'show' as const, title: '3rd Rock' };
		expect((await api.change(title, { seasons: [1, 3] }))?.seasons).toEqual([1, 3]);
		expect(await api.change(title, { delete: true })).toBeNull();
		await api.remove(['tt1', 'tt2']);
		expect(calls.map(({ method, url, body }) => [method, url, body && JSON.parse(body)])).toEqual([['POST', '/api/wanted', { ...title, seasons: [1, 3] }], ['DELETE', '/api/wanted?imdbId=tt0115082', undefined], ['DELETE', '/api/wanted', { imdbIds: ['tt1', 'tt2'] }]]);
	});

	it('says why a list could not be followed', async () => {
		await expect(server(400, { error: 'That Trakt list is private' }).api.follow('https://trakt.tv/lists/1')).rejects.toThrow('That Trakt list is private');
	});
});

describe('a Simkl list', () => {
	it('is followed by its page, and told apart when DMM has no Simkl sign-in to read it with', async () => {
		const good = server(200, { name: 'Simkl list 216324', count: 3, added: 3, alreadyWanted: 0, overCap: 0, noImdbId: 0 });
		await good.api.follow(simklListUrl(8199460, 216324));
		expect(JSON.parse(good.calls[0].body)).toEqual({ url: 'https://simkl.com/8199460/list/216324' });
		// The refusals of dmm 04ee3a5d, src/services/wantedLists.ts.
		const refused = (error: string) => server(400, { error }).api.follow(simklListUrl(1, 2)).catch(needsSimklOnDmm);
		expect(await refused('Sign in to Simkl on DMM first, at debridmediamanager.com/simkl/mylists, then follow the Simkl list')).toBe(true);
		expect(await refused('Your Simkl sign-in on DMM has ended. Sign in to Simkl on DMM again, then follow the list again')).toBe(true);
		expect(await refused('That Simkl list is private')).toBe(false);
	});

	it('asks for a Simkl link only on a DMM that takes one, and hands it over with the list', async () => {
		const words = 'Sign in to Simkl on DMM first, at debridmediamanager.com/simkl/mylists, then follow the Simkl list';
		const refused = (body: object) => server(400, body).api.follow(simklListUrl(1, 2)).catch(needsSimklLink);
		// dmm feat/app-simkl-follow, src/pages/api/wanted/lists.ts; before it the answer had only the words.
		expect(await refused({ error: words, simklSignIn: true })).toBe(true);
		expect(await refused({ error: words })).toBe(false);
		const { api, calls } = server(200, {});
		const simkl = { access_token: 'AT', refresh_token: 'RT', token_type: 'Bearer', expires_in: 604800 };
		await api.follow(simklListUrl(1, 2), simkl);
		expect(JSON.parse(calls[0].body)).toEqual({ url: 'https://simkl.com/1/list/2', simkl });
	});
});

describe("Home's warning", () => {
	const now = Date.parse('2026-12-26T12:00:00Z');
	const old = { count: 3, since: '2026-12-01T00:00:00.000Z', lastPolledAt: null };
	const kept = (text: string | null) => ({ read: async () => text, write: async () => undefined });

	it('warns once a list has sat unread for a day, asking DMM for no titles', async () => {
		const { calls, api } = server(200, old);
		expect(await unreadWarning(api, kept(null), now)).toEqual({ never: true });
		expect(calls[0]).toMatchObject({ url: '/api/wanted/status', method: 'GET', headers: { 'x-dmm-sponsor': 'signed' } });
		expect(await unreadWarning(server(200, { ...old, lastPolledAt: '2026-12-26T11:00:00.000Z' }).api, kept(null), now)).toBeNull();
	});

	it('stays closed for a week after a dismissal, and through an error', async () => {
		const { calls, api } = server(200, old);
		const day = 86_400_000;
		expect(await unreadWarning(api, kept(String(now - 6 * day)), now)).toBeNull();
		expect(calls).toHaveLength(0);
		expect(await unreadWarning(api, kept(String(now - 8 * day)), now)).toEqual({ never: true });
		expect(await unreadWarning(server(429, { error: 'Rate limit exceeded' }).api, kept(null), now)).toBeNull();
	});
});

describe('the list', () => {
	const items = [stored(null, undefined, { id: 'a', kind: 'movie', title: 'Zulu', createdAt: '2026-10-01T00:00:00Z', fulfilledAt: '2026-10-05T00:00:00Z', fulfilled: { release: 'Zulu.1080p', upgradeTo: '2160p' } }), stored(null, undefined, { id: 'b', kind: 'movie', title: 'Alien' }), stored([1], undefined, { id: 'c' })];
	const ids = (query: Partial<Parameters<typeof shownItems>[1]>) => shownItems(items, { kind: 'movie', search: '', status: 'all', sort: 'added', ...query }).map((item) => item.id);

	it('filters and sorts one kind', () => {
		expect(ids({})).toEqual(['b', 'a']);
		expect(ids({ sort: 'fetched' })).toEqual(['a', 'b']);
		expect(ids({ sort: 'title' })).toEqual(['b', 'a']);
		expect(ids({ status: 'waiting' })).toEqual(['b']);
		expect(ids({ status: 'upgrade' })).toEqual(['a']);
		expect(ids({ search: ' ZUL' })).toEqual(['a']);
		expect(ids({ kind: 'show' })).toEqual(['c']);
	});

	it('says which seasons are wanted', () => {
		expect([stored(null), stored(null, [1, 2]), stored(null, [3]), stored([1, 3]), stored([2]), stored([], undefined, { pins: [{ id: 'p', release: 'r' }] })].map(seasonsLabel)).toEqual(['All seasons', 'Season 3 on', 'All seasons but 3', 'Seasons 1, 3', 'Season 2', '1 episode sent to zurg']);
	});

	it('knows the last read, of the list or of a title, and when that is a day ago', () => {
		expect(lastRead([stored(null, undefined, { lastPolledAt: '2026-10-02T00:00:00Z' })], '2026-10-01T00:00:00Z')).toBe('2026-10-02T00:00:00Z');
		expect(lastRead([], null)).toBeNull();
		expect(wantedUnread({ count: 1, since: '2026-10-01T00:00:00Z', lastPolledAt: null }, Date.parse('2026-10-03T00:00:00Z'))).toEqual({ never: true });
	});

	it('sums up a followed list and an import', () => {
		expect(followSummary({ name: 'Heist', count: 1200, added: 1, alreadyWanted: 2, overCap: 0, noImdbId: 3 })).toBe('Following Heist (1,200 titles): 1 added, 2 already wanted. 3 left out for having no IMDb id.');
		expect(importSummary({ app: 'sonarr', found: 1, added: 1, alreadyWanted: 0, overCap: 0, noImdbId: 0, notAvailable: 0, seasonsTmdbLacks: [{ title: 'Show', seasons: [4, 5] }] })).toContain('Sonarr is searching for 1 title: 1 added. 2 seasons of Show will not be fetched');
	});

	it("turns the account's Trakt lists into the addresses DMM reads", () => {
		expect(traktListUrl({ id: 'watchlist', kind: 'watchlist' }, 'me')).toBe('https://trakt.tv/users/me/watchlist');
		expect(traktListUrl({ id: 'watchlist', kind: 'watchlist' }, undefined)).toBeNull();
		expect(traktListUrl({ id: '123', kind: 'own' }, undefined)).toBe('https://trakt.tv/lists/123');
	});
});

it("cuts only the database out of a backup, never the file with the app's key", async () => {
	const zip = new Uint8Array(readFileSync(new URL('./test/fixtures/radarr-backup-sample.zip', import.meta.url)));
	const { name, data } = await deflatedZipMember(bytesAsBlob(zip), (member) => /^(radarr|sonarr)\.db$/i.test(member));
	expect(name).toBe('radarr.db');
	expect(inflateRawSync((data as unknown as { bytes: Uint8Array }).bytes).subarray(0, 15).toString()).toBe('SQLite format 3');
});
