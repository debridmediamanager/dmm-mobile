import { describe, expect, it } from 'vitest';
import anime from './test/fixtures/anime-search-baka-to-test-2026-11-09.json';
import trakt from './test/fixtures/trakt-search-test-2026-11-09.json';
import { animePagePath, animeSlug, dmmPageUrl, imdbIdIn, searchAnime, searchTarget, searchTitles } from './search';

const answer = (status: number, body: unknown) => async () => ({ status, json: async () => body });

describe('searchTitles', () => {
	// DMM's /api/trakt/search for "test", as captured: shows and movies with posters, one with no IMDb id.
	it('turns Trakt results into DMM pages, posters included', async () => {
		const rows = await searchTitles('test', answer(200, trakt));

		expect(rows[0]).toEqual({
			key: 'show-tt22003362',
		imdbId: 'tt22003362',
			title: "Special Forces: World's Toughest Test",
			year: 2023,
			badge: 'Show',
			anime: false,
			poster: 'https://media.trakt.tv/shows/200996/medium/poster.webp',
			path: '/show/tt22003362',
		});
		expect(rows.some((row) => row.path.startsWith('/movie/tt'))).toBe(true);
	});

	// Trakt answers 50; all of them pushed the anime rows out of sight below the titles.
	it('keeps the six best titles, as DMM web does', async () => {
		expect(trakt.length).toBe(7);
		expect(await searchTitles('test', answer(200, trakt))).toHaveLength(6);
	});

	it('sends a title with no IMDb id to DMM search', async () => {
		const [row] = await searchTitles('test', answer(200, [trakt.at(-1)]));
		expect(row.path).toMatch(/^\/search\?query=/);
	});

	it('says so when DMM refuses', async () => {
		await expect(searchTitles('test', answer(503, {}))).rejects.toThrow('Search failed (503)');
	});
});

describe('searchAnime', () => {
	it('keeps three rows with a page, once each, as DMM web does', async () => {
		const rows = await searchAnime('Baka to Test', answer(200, anime));

		expect(rows.map((row) => [row.path, row.badge])).toEqual([
			['/anime/6747', 'TV'],
			['/anime/8235', 'TV'],
			['/anime/mal-10431', 'ONA'],
		]);
		expect(rows[0].poster).toMatch(/^https:\/\/media\.kitsu\.app\//);
	});

	it('leaves two letters to Trakt', async () => {
		expect(await searchAnime('ba', () => Promise.reject(new Error('asked')))).toEqual([]);
	});

	it('skips a row with no page', () => {
		expect(animePagePath('anime:mal-null')).toBeNull();
	});
});

describe('imdbIdIn', () => {
	it('finds a typed or pasted IMDb id', () => {
		expect(imdbIdIn('https://www.imdb.com/title/tt0111161/')).toBe('tt0111161');
		expect(imdbIdIn('test')).toBeNull();
	});
});

describe('dmmPageUrl', () => {
	const STATE = { 'rd:refreshToken': '"RT"' };

	it('hands the app state over and puts the code in the fragment', async () => {
		let sent: unknown;
		const url = await dmmPageUrl('/movie/tt0111161', STATE, async (_url, init) => {
			sent = JSON.parse(init!.body);
			return { status: 200, json: async () => ({ code: 'C0DE' }) };
		});

		expect(sent).toEqual({ state: STATE });
		expect(url).toBe('https://debridmediamanager.com/movie/tt0111161#handoff=C0DE');
	});

	it('still opens the page, signed out, when DMM cannot take the handoff', async () => {
		expect(await dmmPageUrl('/movie/tt0111161', STATE, answer(503, {}))).toBe('https://debridmediamanager.com/movie/tt0111161');
		expect(await dmmPageUrl('/movie/tt0111161', STATE, () => Promise.reject(new Error('offline')))).toBe('https://debridmediamanager.com/movie/tt0111161');
	});
});

it('asks DMM about an AniDB page by its AniDB id, not as the Kitsu entry of that number', () => {
	expect(animeSlug('20339')).toBe('anidb-20339');
	expect(animeSlug('mal-1278')).toBe('mal-1278');
	expect(animeSlug('anidb-20339')).toBe('anidb-20339');
});

describe('searchTarget', () => {
	const row = { key: 'k', title: 'T', badge: 'TV', anime: false, path: '/search?query=T' };

	// On a TV every anime result was a QR code although its releases open in the app.
	it('opens anime in the app on every device, a title without an id on DMM', () => {
		expect(searchTarget({ ...row, anime: true, path: '/anime/17617' })).toEqual({ screen: 'anime', slug: 'anidb-17617' });
		expect(searchTarget({ ...row, anime: true, path: '/anime/mal-1278' })).toEqual({ screen: 'anime', slug: 'mal-1278' });
		expect(searchTarget({ ...row, imdbId: 'tt0111161' })).toEqual({ screen: 'title', imdbId: 'tt0111161' });
		expect(searchTarget(row)).toEqual({ screen: 'web', path: '/search?query=T' });
	});
});
