import { describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android', isTV: false } }));
vi.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined }));
import { summarize } from './mediaInfo';
import { animeEntries, animeSite, archiveOn, bestToAdd, cacheNotes, entryLabels, evidence, hasVideos, imdbPages, movedCopy, releaseSections, seasonName, seasonNumbers, seedLine, startingQuery, storedStats, stremioPage, toggleVideos, transferred, videoChips, wordChips } from './releaseExtras';
import type { ReleaseTarget } from './releaseSearch';
import animeByImdb from './test/fixtures/dmm-anime-by-imdb-frieren-2026-12-26.json';
import franchise from './test/fixtures/dmm-anime-franchise-frieren-2026-12-26.json';
import showInfo from './test/fixtures/dmm-info-show-abbott-elementary-2026-11-12.json';
import type { SearchResult } from './web/services/mediasearch';
import { quickSearch } from './web/utils/quickSearch';

const movie: ReleaseTarget = { kind: 'movie', imdbId: 'tt1', title: 'Spider-Man: Far (500) Home' };
const season: ReleaseTarget = { kind: 'season', imdbId: 'tt2', title: 'Show', season: 2, episodeCounts: { 1: 3, 2: 10 }, seasonCount: 2, anime: false };
const row = (change: Partial<SearchResult>): SearchResult => ({ title: 'Film 1080p', fileSize: 1024, hash: 'a'.repeat(40), rdAvailable: false, adAvailable: false, tbAvailable: false, pmAvailable: false, ocAvailable: false, dlAvailable: false, files: [], noVideos: false, medianFileSize: 0, biggestFileSize: 0, videoCount: 0, ...change });
const prefs = (values: Record<string, string>) => ({ get: (name: string) => values[name] ?? '', on: (name: string) => values[name] === 'true' }) as unknown as Parameters<typeof startingQuery>[2];
const found = (query: string, titles: string[]) => quickSearch(query, titles.map((title, n) => row({ title, hash: String(n).repeat(40) }))).map(({ title }) => title);

describe('the filter a page opens with', () => {
	it('holds a film to its year, give or take what Settings says', () => {
		const titles = ['Film 2014 1080p', 'Film 2015 1080p', 'Film 2016 1080p'];
		const at = (movieYearFilter: string) => found(startingQuery(movie, 2014, prefs({ movieYearFilter })), titles).length;
		expect([at('off'), at('0'), at('1'), at('2')]).toEqual([3, 1, 2, 3]);
		expect(startingQuery(movie, NaN, prefs({ movieYearFilter: '1' }))).toBe('');
	});
	it('holds a show to its season, specials too, beside the saved filter', () => {
		const query = startingQuery(season, 0, prefs({ showSeasonFilter: 'true', defaultTorrentsFilter: ' 1080p  -cam' }));
		expect(query.startsWith('1080p -cam ')).toBe(true);
		expect(found(query, ['Show S02E01 1080p', 'Show Season 2 1080p', 'Show S01 1080p', 'Show S02 720p'])).toEqual(['Show S02E01 1080p', 'Show Season 2 1080p']);
		expect(found(startingQuery({ ...season, season: 0 }, 0, prefs({ showSeasonFilter: 'true' })), ['Show S00E01', 'Show S01E01'])).toEqual(['Show S00E01']);
		expect(startingQuery(season, 0, prefs({ showSeasonFilter: 'false', movieYearFilter: '1' }))).toBe('');
	});
});

describe('ready filters', () => {
	it('offers the title\'s words and year, with signs a release may leave out', () => {
		const chips = wordChips(movie, { year: 2999 });
		expect(chips.map(({ label }) => label)).toEqual(['spider-man', 'far', '(500)', 'home', '2999']);
		expect(found(chips[0].query, ['Spiderman 2019', 'Spider.Man.2021', 'Spider Woman'])).toEqual(['Spiderman 2019', 'Spider.Man.2021']);
		expect(found(chips[2].query, ['500 Days', '(500) Days', 'Days'])).toHaveLength(2);
		expect(wordChips(season, {}).map(({ label }) => label)).toEqual(['show', 's02']);
		expect(wordChips({ kind: 'anime', slug: 'anidb-1', imdbId: '', title: 'Frieren' }, { year: 2023 }).map(({ label }) => label)).toEqual(['frieren']);
	});
	it('offers the good sources only for a film that is out digitally', () => {
		const [quality] = wordChips(movie, { year: '2014' });
		expect(quality.label).toBe('Quality releases');
		expect(found(quality.query, ['Film WEB-DL', 'Film BluRay', 'Film HDTS'])).toHaveLength(2);
		expect(wordChips(movie, { year: 2999, digitalReleaseAvailable: true })[0].label).toBe('Quality releases');
	});
	it('counts videos against the season\'s episodes, one choice at a time', () => {
		expect(videoChips(movie, 0).map(({ query }) => query)).toEqual(['videos:1', 'videos:>1']);
		const chips = videoChips(season, 0);
		expect(chips.map(({ label, query }) => [label, query])).toEqual([['Single', 'videos:1'], ['Incomplete', 'videos:>1 videos:<10'], ['Complete', 'videos:10'], ['With extras', 'videos:>10']]);
		const query = toggleVideos('1080p videos:1', chips[1].query);
		expect(query).toBe('1080p videos:>1 videos:<10');
		expect(hasVideos(query, chips[1].query)).toBe(true);
		expect(toggleVideos(query, chips[1].query)).toBe('1080p');
		expect(new Set(videoChips({ ...season, episodeCounts: { 2: 2 } }, 0).map((chip) => chip.query)).size).toBe(3);
	});
});

describe('what is known of a release', () => {
	const now = 10_000_000;
	it('says how old a cache answer is, and which is an archive', () => {
		expect(evidence({ state: 'hit', at: now - 1000 }, true, now)).toBe('cached, just now');
		expect(evidence({ state: 'miss', at: now - 9 * 60_000 }, false, now)).toBe('not cached, 9 min ago');
		expect(evidence({ state: 'record', at: now - 125 * 60_000 }, true, now)).toBe("in DMM's records, 2 h ago (old)");
		expect(evidence(undefined, true, now)).toBe('reported cached, age unknown');
		const packed = row({ tbAvailable: true, archiveOnly: { tb: true }, cacheChecks: { tb: { state: 'hit', at: now }, pm: { state: 'failed', at: now } } });
		expect(cacheNotes(packed, ['rd', 'tb', 'pm', 'pt'], now).split('\n')).toEqual(['TorBox: cached, just now, an archive without a video', 'Premiumize: check failed, just now']);
		expect([archiveOn(packed, 'tb'), archiveOn(packed, 'rd')]).toEqual([true, false]);
	});
	it('says who shares it only where no service has it', () => {
		const trackerStats = { seeders: 3, leechers: 0, downloads: 0, hasActivity: false };
		expect(seedLine(row({ trackerStats }))).toBe('3 seeding');
		expect(seedLine(row({ trackerStats: { ...trackerStats, seeders: 0 } }))).toBe('No seeders');
		expect(seedLine(row({ trackerStats, tbAvailable: true }))).toBe('');
		expect(seedLine(row({}))).toBe('');
	});
	it('lists its files, first name and media info before it is added', () => {
		const listed = row({ title: 'Film.2024.1080p', files: [{ fileId: 1, filename: 'Film/Film.mkv', filesize: 2 * 1024 ** 3 }, { fileId: 2, filename: 'Film/film.nfo', filesize: 10 }] });
		listed.origin = { source: 'DMM', sizeSource: 'DMM', row: row({ title: 'Film [Group]' }) };
		const probes = [summarize('Film/Film.mkv', 2 * 1024 ** 3, { streams: [{ codec_type: 'audio', codec_name: 'ac3', channels: 6, tags: { language: 'eng' } }] })];
		const sections = releaseSections(listed, '2.0 GB', 'TorBox: cached, just now', probes);
		expect(sections[0].rows).toEqual([{ text: '2.0 GB', note: listed.hash }, { text: 'Film [Group]', note: 'Original name' }, { text: 'TorBox: cached, just now' }]);
		expect(sections[1]).toEqual({ title: 'Videos (1)', rows: [{ text: 'Film.mkv', note: '2.0 GB' }, { text: 'and 1 other file' }] });
		expect(sections.slice(2).map(({ title }) => title)).toEqual(['Media info', 'Audio (1)']);
		const last = (asked: null | undefined | []) => releaseSections(row({}), '', '', asked).at(-1)!.rows[0].text;
		expect([last(null), last([]), last(undefined)]).toEqual(['Asking DMM…', 'DMM has none for this release yet.', 'DMM did not answer. Try again later.']);
	});
});

describe('asking DMM', () => {
	const hashes = Array.from({ length: 150 }, (_, n) => n.toString(16).padStart(40, '0'));
	it('reads stored seeders 100 at a time, apart enough for DMM\'s limit', async () => {
		const order: string[] = [];
		const post = vi.fn(async (_path: string, init?: RequestInit) => {
			order.push('ask');
			const { hashes: batch } = JSON.parse(String(init?.body));
			return new Response(JSON.stringify([{ hash: batch[0].toUpperCase(), seeders: 4, leechers: 1, downloads: 9, successfulTrackers: 2, totalTrackers: 5, lastChecked: '2026-12-26T00:00:00.000Z' }]));
		});
		const got = new Map();
		const batches: number[] = [];
		await storedStats(hashes, 'tt1', (stats, batch) => (batches.push(batch.length), stats.forEach((value, hash) => got.set(hash, value))), { signal: new AbortController().signal, post, wait: async (ms) => void order.push(String(ms > 2000)) });
		expect(batches).toEqual([100, 50]);
		expect(order).toEqual(['true', 'ask', 'true', 'ask']);
		expect(JSON.parse(String(post.mock.calls[0][1]!.body))).toEqual({ hashes: hashes.slice(0, 100), imdbId: 'tt1' });
		expect(got.get(hashes[100])).toEqual({ seeders: 4, leechers: 1, downloads: 9, hasActivity: true });
	});
	it('stops at a refusal, and asks nothing for a page that is gone', async () => {
		const post = vi.fn(async () => new Response('{}', { status: 429 }));
		await storedStats(hashes, 'tt1', () => undefined, { signal: new AbortController().signal, post, wait: async () => undefined });
		expect(post).toHaveBeenCalledTimes(1);
		const gone = new AbortController();
		await storedStats(hashes, 'tt1', () => undefined, { signal: gone.signal, post, wait: async () => gone.abort() });
		expect(post).toHaveBeenCalledTimes(1);
	});
	it('finds the copy a transfer left on Real-Debrid, under its own hash', async () => {
		const post = vi.fn(async (_path: string, _init?: RequestInit) => new Response(JSON.stringify({ transferred: [{ originalHash: hashes[1].toUpperCase(), rewrittenHash: 'B'.repeat(40) }] })));
		const there = await transferred([...hashes, ...hashes], post);
		expect(post.mock.calls.map(([, init]) => JSON.parse(String(init!.body)).hashes.length)).toEqual([200, 100]);
		expect([...there]).toEqual([[hashes[1], 'b'.repeat(40)]]);
		const blocked = row({ tbTransferred: true, tbTransferredHash: 'b'.repeat(40) });
		expect(movedCopy(blocked)).toMatchObject({ hash: 'b'.repeat(40), rdAvailable: true, tbTransferred: false });
		expect(movedCopy({ ...blocked, rdAvailable: true })).toBeNull();
		expect(movedCopy(row({}))).toBeNull();
	});
});

describe('seasons and anime', () => {
	it('offers specials where TMDB has some', () => {
		expect(seasonNumbers(showInfo).slice(-1)).toEqual([0]);
		expect(seasonNumbers({ ...showInfo, has_specials: false })).not.toContain(0);
		expect([seasonName(0), seasonName(3)]).toEqual(['Specials', 'Season 3']);
	});
	it('links a show to its anime entries, the shared words said once', () => {
		const entries = animeEntries(animeByImdb, 'tt22248376');
		expect(entryLabels(entries)).toEqual([
			{ slug: 'anidb-17617', title: 'Sousou no Frieren', label: 'TV' },
			{ slug: 'anidb-18886', title: 'Sousou no Frieren (2026)', label: '(2026) · TV' },
			{ slug: 'anidb-19977', title: 'Sousou no Frieren (2027)', label: '(2027) · TV' },
		]);
		expect(entryLabels(franchise.entries)).toHaveLength(3);
		expect(entryLabels(entries.slice(0, 1))[0].label).toBe('Sousou no Frieren · TV');
		expect(entryLabels([{ anidbId: 1, title: 'Fate Zero', type: 'TV' }, { anidbId: 2, title: 'Fate Zeroes', type: 'OVA' }]).map(({ label }) => label)).toEqual(['Zero · TV', 'Zeroes · OVA']);
		expect(animeEntries(animeByImdb, 'tt0903747')).toEqual([]);
		expect(animeEntries(null, 'tt22248376')).toEqual([]);
	});
	it('knows an entry\'s own page', () => {
		expect(animeSite('anidb-17617')).toEqual({ name: 'AniDB', url: 'https://anidb.net/anime/17617' });
		expect(animeSite('mal-26395')?.url).toBe('https://myanimelist.net/anime/26395');
		expect(animeSite('')).toBeNull();
	});
});

describe('ways out of the page', () => {
	it('adds the best film a service can play, unless the library has it', () => {
		const [missing, packed, best, next] = [row({ hash: '1' }), row({ hash: '2', tbAvailable: true, archiveOnly: { tb: true } }), row({ hash: '3', tbAvailable: true }), row({ hash: '4', tbAvailable: true })];
		const listed = [missing, packed, best, next];
		expect(bestToAdd(listed, 'tb', () => false)).toBe(best);
		expect(bestToAdd(listed, 'tb', (each) => each === best)).toBeNull();
		expect(bestToAdd(listed, 'rd', () => false)).toBeNull();
	});
	it('opens a film, or a show at the picked episode, specials too', () => {
		expect(stremioPage(movie, null)).toBe('stremio:///detail/movie/tt1/tt1');
		expect(stremioPage(season, 4)).toBe('stremio:///detail/series/tt2/tt2:2:4');
		expect(stremioPage({ ...season, season: 0 }, 'packs')).toBe('stremio:///detail/series/tt2/tt2:0:1');
		expect(stremioPage({ kind: 'anime', slug: 'anidb-1', imdbId: 'tt3', title: 'A' }, null)).toBeNull();
	});
	it('leads an anime entry to its show or film', () => {
		expect(imdbPages('anidb-17617', {}, franchise)).toEqual([{ kind: 'tv', imdbId: 'tt22248376' }]);
		expect(imdbPages('anidb-1', { imdbid: 'tt5' }, { entries: [{ anidbId: 1, title: 'A', type: 'MOVIE' }], imdbIds: [] })).toEqual([{ kind: 'movie', imdbId: 'tt5' }]);
		expect(imdbPages('mal-1', { imdbid: '' }, { entries: [], imdbIds: [] })).toEqual([]);
	});
});
