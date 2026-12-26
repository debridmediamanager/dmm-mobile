import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));
vi.mock('expo-file-system', () => ({ File: class {}, Paths: {} }));

import { comingUp, episodeReleases, fetchDetails, fetchRecentAnime, fetchShelves, GENRES, parseBrowseKey, TOPICS, trailerUrl } from './explore';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./test/fixtures/${name}-2026-12-26.json`, import.meta.url), 'utf8'));
const serve = (body: unknown, status = 200) => {
	const urls: string[] = [];
	return { urls, fetcher: async (url: string) => (urls.push(url), { status, json: async () => body }) };
};

describe('browse keys', () => {
	it('keeps the colons of a title and reads tv, show and movie', () => {
		expect(parseBrowseKey("show:tt22248376:Frieren: Beyond Journey's End")).toEqual([{ imdbId: 'tt22248376', kind: 'tv', title: "Frieren: Beyond Journey's End" }]);
		expect(parseBrowseKey('tv:tt0086759')).toEqual([{ imdbId: 'tt0086759', kind: 'tv', title: '' }]);
		expect(parseBrowseKey('movie:null:Nothing')).toEqual([]);
		expect(parseBrowseKey(null)).toEqual([]);
	});
});

describe('shelves', () => {
	it('reads a topic, one shelf per list', async () => {
		const { urls, fetcher } = serve(fixture('dmm-browse-heist'));
		const shelves = await fetchShelves({ type: 'topic', topic: 'heist' }, fetcher);
		expect(urls[0]).toContain('/api/info/browse?search=heist');
		expect(shelves[0].title).toBe('Heist');
		expect(shelves[0].entries[0]).toEqual({ imdbId: 'tt0274117', kind: 'movie', title: 'Read My Lips' });
	});

	it('reads recently updated titles, each once', async () => {
		const raw = fixture('dmm-browse-recent') as string[];
		const [shelf] = await fetchShelves({ type: 'recent' }, serve([...raw, raw[0]]).fetcher);
		expect(shelf.entries).toHaveLength(new Set(raw).size);
	});

	it('reads full search results with their years', async () => {
		const [shelf] = await fetchShelves({ type: 'search', query: 'abbott' }, serve(fixture('dmm-search-abbott')).fetcher);
		expect(shelf.entries[0]).toEqual({ imdbId: 'tt14218830', kind: 'tv', title: 'Abbott Elementary', year: 2021 });
	});

	it('reads related titles and a person as film and show shelves', async () => {
		const related = serve(fixture('dmm-related-abbott'));
		expect((await fetchShelves({ type: 'related', imdbId: 'tt14218830', kind: 'tv' }, related.fetcher))[0].entries[0]).toMatchObject({ title: 'The Office', year: 2024, kind: 'tv' });
		expect(related.urls[0]).toContain('/api/related/show?imdbId=tt14218830');
		expect((await fetchShelves({ type: 'person', slug: 'sofia-coppola' }, serve(fixture('dmm-person-sofia-coppola')).fetcher)).map((shelf) => shelf.title)).toEqual(['Movies', 'Shows']);
	});

	it('shows a genre with the lists that answered, and an error when none did', async () => {
		const row = [{ title: 'Heat', year: 1995, ids: { imdb: 'tt0113277' } }];
		const partly = async (url: string) => ({ status: url.includes('trending') ? 500 : 200, json: async () => row });
		expect((await fetchShelves({ type: 'genre', genre: 'crime' }, partly)).map((shelf) => shelf.title)).toEqual(['Popular movies', 'Popular shows']);
		await expect(fetchShelves({ type: 'genre', genre: 'crime' }, serve({}, 500).fetcher)).rejects.toThrow('Trakt could not be read (500)');
	});

	it('says a refused search is no empty result', async () => {
		await expect(fetchShelves({ type: 'search', query: 'x' }, serve({}, 429).fetcher)).rejects.toThrow('too often');
	});
});

describe('title details', () => {
	it('lists the director first, and a creator who acts once with both roles', async () => {
		const film = await fetchDetails('tt1727587', 'movie', serve(fixture('dmm-movie-details-sintel')).fetcher);
		expect(film.people[0]).toMatchObject({ name: 'Colin Levy', role: 'Director', slug: undefined });
		expect(film.people[1]).toMatchObject({ slug: 'halina-reijn', photo: 'https://image.tmdb.org/t/p/w185/su9FMcM5wKfZiSNs35OLlot4hLd.jpg' });
		expect(film.facts).toEqual(['14 min', 'TMDB 7.3']);
		const show = await fetchDetails('tt14218830', 'tv', serve(fixture('dmm-show-details-abbott')).fetcher);
		expect(show.people.filter((person) => person.name === 'Quinta Brunson')).toMatchObject([{ role: 'Creator · Janine Teagues' }]);
		expect(film.aired).toBe('');
		expect(show.aired).toBe('First aired Dec 7, 2021 · Last aired Dec 9, 2026');
		expect(show.facts).toEqual(['6 seasons', '101 episodes', 'Returning Series', 'TMDB 7.6']);
	});
});

it('reads recent anime with the page id DMM gives each entry', async () => {
	expect((await fetchRecentAnime(serve(fixture('dmm-anime-recent')).fetcher))[0]).toMatchObject({ id: '19835', title: 'Guangyin Zhi Wai', type: 'ONA' });
});

it("holds DMM web's genres and topics", () => {
	expect(GENRES).toHaveLength(27);
	expect(new Set(TOPICS).size).toBe(TOPICS.length);
});

// The calendar sent an aired episode to DMM web in the browser, or a TV to a QR code.
it("opens a calendar episode's releases on its season and episode", () => {
	const ep = { imdbId: 'tt14218830', show: 'Abbott Elementary', season: 6, episode: 5, title: '', airsAt: 0 };
	expect(episodeReleases(ep)).toEqual({ kind: 'tv', imdbId: 'tt14218830', title: 'Abbott Elementary', season: 6, episode: 5 });
});

describe('a trailer and what comes next', () => {
	const recorded = (name: string) => JSON.parse(readFileSync(`src/test/fixtures/dmm-info-show-${name}-2026-11-12.json`, 'utf8'));
	const at = Date.parse('2026-11-12T12:00:00Z');

	it('links the YouTube trailer DMM names, and none for anything else', () => {
		expect(trailerUrl(recorded('sightings'))).toBe('https://www.youtube.com/watch?v=hzcJoZ2hNEA');
		expect(trailerUrl({ trailer: 'https://youtu.be/l4lP8roLz3I?t=3' })).toBe('https://www.youtube.com/watch?v=l4lP8roLz3I');
		for (const trailer of ['', undefined, null, 'https://vimeo.com/1']) expect(trailerUrl({ trailer })).toBeNull();
	});

	it("names a show's next episode, then the last once that has aired", () => {
		expect(comingUp(recorded('tulsa-king'), 'tv', at)?.label).toMatch(/^Next: S04E05 · \w+, Nov 13, /);
		expect(comingUp(recorded('tulsa-king'), 'tv', at + 7 * 86_400_000)?.label).toBe('Airing (last S04E05)');
		expect(comingUp({ status: 'Returning Series', last_episode_to_air: { first_aired: '2026-11-06', season_number: 4, episode_number: 4 } }, 'tv', at)).toEqual({ label: 'Airing (last S04E04)', detail: 'Last aired Fri, Nov 6' });
		expect(comingUp(recorded('sightings'), 'tv', at)).toBeNull();
	});

	// Cases from dmm src/utils/movieReleaseDates.test.ts; DMM answers a film's year as text or a number.
	it("gives a film's digital release only while it is to come", () => {
		const film = { year: 2026, expectedDigitalReleaseDate: '2027-01-29', expectedDigitalReleaseSource: 'estimated', digitalReleaseAvailable: false };
		expect(comingUp(film, 'movie', at)?.label).toBe('Digital ~Jan 29, 2027');
		expect(comingUp({ ...film, expectedDigitalReleaseSource: 'tmdb' }, 'movie', at)?.label).toBe('Digital Jan 29, 2027');
		expect(comingUp({ ...film, digitalReleaseAvailable: true }, 'movie', at)).toBeNull();
		expect(comingUp({ ...film, year: 1972 }, 'movie', at)).toBeNull();
		expect(comingUp({}, 'movie', at)).toBeNull();
	});
});
