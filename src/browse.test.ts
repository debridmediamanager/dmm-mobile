import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({ getItemAsync: vi.fn(async () => null), setItemAsync: vi.fn(), deleteItemAsync: vi.fn() }));
vi.mock('expo-file-system', () => ({ File: class {}, Paths: {} }));

import { BROWSE_TTL, BrowseStore, browseCard, rankBrowse } from './browse';
// DMM's /api/info/trakt?browse=movies and ?browse=shows, read 2026-11-27: each Trakt list cut to its first six items
// (unchanged), and the four shows Trakt lists without an IMDb id kept.
import moviesJson from './test/fixtures/dmm-info-trakt-movies-first6-2026-11-27.json';
import showsJson from './test/fixtures/dmm-info-trakt-shows-first6-2026-11-27.json';

const movies: any = moviesJson;
const shows: any = showsJson;

const NOW = Date.parse('2026-11-27T00:00:00Z');

const mediaOf = (item: any) => item.movie ?? item.show ?? item;
const allItems = (body: any) => body.categories.flatMap((category: any) => Object.values(category.results).flat()).map(mediaOf);
const dateOf = (media: any) => Date.parse(media.released || media.first_aired || `${media.year}-01-01`);

describe('rankBrowse, on DMM web’s answers', () => {
	it('lists each film once, the newest first, the upcoming ones last and soonest first, as DMM web’s /trakt/movies does', () => {
		const ranked = rankBrowse(movies, NOW);
		const ids = ranked.map((entry) => entry.imdbId);
		expect(new Set(ids).size).toBe(ids.length);
		expect(ranked).toHaveLength(34);
		expect(ranked.every((entry) => entry.kind === 'movie')).toBe(true);
		// Box Office is wrapped ({ revenue, movie }), Popular is the bare film: both counted.
		expect(movies.categories[0].results['Box Office'][0]).toHaveProperty('movie');
		expect(movies.categories[1].results.Popular[0]).not.toHaveProperty('movie');
		expect(ids).toContain(mediaOf(movies.categories[1].results.Popular[0]).ids.imdb);
		expect(ranked[0]).toEqual({ imdbId: 'tt32558705', kind: 'movie', title: 'The Hunger Games: Sunrise on the Reaping', year: 2026 });
		const media = new Map(allItems(movies).map((item: any) => [item.ids.imdb, item]));
		const dates = ranked.map((entry) => dateOf(media.get(entry.imdbId)));
		const upcoming = dates.findIndex((at) => at > NOW);
		expect(upcoming).toBe(28);
		expect(ranked[upcoming].title).toBe('Avengers: Doomsday');
		expect(dates.slice(0, upcoming).every((at, n, all) => at <= NOW && (n === 0 || at <= all[n - 1]))).toBe(true);
		expect(dates.slice(upcoming).every((at, n, all) => at > NOW && (n === 0 || at >= all[n - 1]))).toBe(true);
		expect(ranked.at(-1)?.title).toBe('Shrek 5');
	});

	it('lists shows as shows, leaving out the ones Trakt has no IMDb id for', () => {
		const ranked = rankBrowse(shows, NOW);
		expect(allItems(shows).filter((item: any) => !item.ids.imdb)).toHaveLength(4);
		expect(ranked).toHaveLength(35);
		expect(ranked.every((entry) => entry.kind === 'tv' && /^tt\d+$/.test(entry.imdbId))).toBe(true);
		expect(ranked[0]).toEqual({ imdbId: 'tt18224594', kind: 'tv', title: 'Blade Runner 2099', year: 2026 });
		expect(ranked.findIndex((entry) => entry.title === 'Trinity')).toBe(30);
	});

	it('breaks a tie on the date by how many of the lists hold the title', () => {
		const film = (imdb: string) => ({ title: imdb, year: 2020, released: '2020-05-01', ids: { imdb } });
		const body = { mediaType: 'movie', categories: [{ name: 'A', results: { One: [film('tt1'), film('tt2')], Two: [{ watchers: 3, movie: film('tt2') }] } }] };
		expect(rankBrowse(body, NOW).map((entry) => entry.imdbId)).toEqual(['tt2', 'tt1']);
	});

	it('gives nothing for a DMM without Trakt (no categories) or an answer that is not DMM’s', () => {
		expect(rankBrowse({ mediaType: 'movie', categories: [] }, NOW)).toEqual([]);
		expect(rankBrowse({ error: 'Failed to fetch trakt information' }, NOW)).toEqual([]);
		expect(rankBrowse(null, NOW)).toEqual([]);
	});
});

describe('browseCard', () => {
	it('names the title and year for screen readers, and says when the library holds it', () => {
		expect(browseCard({ imdbId: 'tt32558705', kind: 'movie', title: 'The Hunger Games: Sunrise on the Reaping', year: 2026 }, false)).toEqual({
			title: 'The Hunger Games: Sunrise on the Reaping',
			detail: '2026',
			label: 'The Hunger Games: Sunrise on the Reaping (2026), film',
		});
		expect(browseCard({ imdbId: 'tt18224594', kind: 'tv', title: 'Blade Runner 2099' }, true)).toEqual({ title: 'Blade Runner 2099', detail: 'In library', label: 'Blade Runner 2099, show, in your library' });
	});
});

describe('BrowseStore', () => {
	const setup = (saved: string | null = null) => {
		const store = { text: saved, read: vi.fn(async () => store.text), write: vi.fn(async (text: string) => void (store.text = text)) };
		let now = NOW;
		const fetcher = vi.fn(async (_url: string) => ({ status: 200, json: async () => movies }));
		const browse = new BrowseStore(store, fetcher, () => now);
		return { store, fetcher, browse, later: (ms: number) => void (now += ms) };
	};

	it('asks DMM’s page endpoint, keeps the ranked list on the device and is fresh for an hour', async () => {
		const { store, fetcher, browse, later } = setup();
		expect(await browse.cached('movies')).toBeUndefined();
		const got = await browse.fetch('movies');
		expect(fetcher).toHaveBeenCalledWith('https://debridmediamanager.com/api/info/trakt?browse=movies');
		expect(got.entries).toHaveLength(34);
		await vi.waitFor(() => expect(store.write).toHaveBeenCalled());
		// What is kept is the short list, not DMM's 2 MB answer.
		expect(store.text!.length).toBeLessThan(5000);
		const reopened = new BrowseStore(store, fetcher, () => NOW + 1);
		const kept = await reopened.cached('movies');
		expect(kept?.entries).toEqual(got.entries);
		expect(await reopened.cached('shows')).toBeUndefined();
		expect(browse.stale(kept!)).toBe(false);
		later(BROWSE_TTL + 1);
		expect(browse.stale(kept!)).toBe(true);
	});

	it('fails with a message to retry on, keeping the last list, when DMM cannot be reached or refuses', async () => {
		const { fetcher, browse } = setup();
		await browse.fetch('movies');
		fetcher.mockRejectedValueOnce(new TypeError('Network request failed'));
		await expect(browse.fetch('movies')).rejects.toThrow('DMM cannot be reached. Check your connection and try again.');
		fetcher.mockResolvedValueOnce({ status: 500, json: async () => ({ error: 'Failed to fetch trakt information' }) });
		await expect(browse.fetch('movies')).rejects.toThrow('DMM could not list movies (500). Try again in a minute.');
		expect((await browse.cached('movies'))?.entries).toHaveLength(34);
	});

	it('treats an unreadable kept file as nothing kept', async () => {
		const { browse } = setup('{not json');
		expect(await browse.cached('movies')).toBeUndefined();
	});
});
