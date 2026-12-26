import { describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android', isTV: false } }));
vi.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined }));
import { seasonChips } from './releaseView';
import { markPacks, orderReleases, releasesOf, releaseSelects, resolutionChips, titleTerms, toggleTerm } from './usenetView';
import { createTvEpisodeReader, type TvEpisodeFilter } from './web/utils/tvEpisodes';
import { filterReleases, mergeReleases, type UsenetRelease } from './web/utils/usenetMerge';

const GB = 1024 ** 3;
const row = (title: string, size = 1): UsenetRelease => ({ key: title, title, size: size * GB });

describe('best match on the Usenet tab', () => {
	const rows = [row('Film.2023.1080p.WEB-DL', 5), row('Film.2023.2160p.WEB-DL', 20), row('Film.2023.1080p.BluRay', 9)];
	it('lists what fits first, and the biggest first once it is switched off', () => {
		expect(orderReleases(rows, 'res:1080p').map((each) => each.size / GB)).toEqual([9, 5, 20]);
		expect(orderReleases(rows, '').map((each) => each.size / GB)).toEqual([20, 9, 5]);
		expect(rows[0].size / GB).toBe(5);
	});
});

describe('quick filters on the Usenet tab', () => {
	// The titles DMM web tests its own title buttons with (SearchTokens.test.tsx).
	it('offers the words of the title and its year or season', () => {
		const labels = (...args: Parameters<typeof titleTerms>) => titleTerms(...args).map(({ label }) => label);
		expect(labels('Spider-Man: No Way Home', undefined, '2021')).toEqual(['spider-man', 'no', 'way', 'home', '2021']);
		expect(labels('Game of Thrones', 1)).toEqual(['game', 'of', 'thrones', 's01']);
		expect(labels('The Simpsons', 12)).toEqual(['the', 'simpsons', 's12']);
		expect(labels('  The  The Movie ', undefined)).toEqual(['the', 'movie']);
	});
	it.each([
		['Spider-Man', 'Spider.Man.2021.1080p', 'spider.?man'],
		['Amélie', 'Amelie.2001.1080p', 'am.?lie'],
		['進撃の巨人', '進撃の巨人.S01.1080p', '進撃の巨人'],
		['(500) Days of Summer', '500.Days.of.Summer.2009.1080p', '.?500.?'],
		['[REC]', 'REC.2007.1080p', '.?rec.?'],
		['*batteries not included', 'Batteries.Not.Included.1987', '.?batteries'],
		['-ish', 'ish.2024.1080p', 'ish'],
	])('finds the releases of %s by its first word', (title, release, term) => {
		expect(titleTerms(title, undefined)[0].term).toBe(term);
		expect(filterReleases(term, [row(release), row('Unrelated.Film')]).map((each) => each.title)).toEqual([release]);
	});
	it('names no chip after a dash between words', () => {
		expect(titleTerms('Alien - Romulus', undefined).map(({ label }) => label)).toEqual(['alien', 'romulus']);
	});
	it('adds a word to the filter, and takes it out when pressed again', () => {
		expect(toggleTerm('res:1080p', 's01')).toBe('res:1080p s01');
		expect(toggleTerm('res:1080p s01', 's01')).toBe('res:1080p');
	});

	const rows = [row('Film.2023.1080p.BluRay.x264', 9), row('Film.2023.1080p.WEB-DL.H265', 5), row('Film.2023.2160p.WEB-DL.HDR10.H265', 20)];
	const rowsFor = (query: string) => filterReleases(query, rows);
	it('counts what each resolution leaves and leaves out one nothing has', () => {
		expect(resolutionChips('', rowsFor)).toEqual([{ resolution: '2160p', active: false, count: 1 }, { resolution: '1080p', active: false, count: 2 }]);
		expect(resolutionChips('bluray', rowsFor)).toEqual([{ resolution: '1080p', active: false, count: 1 }]);
		expect(resolutionChips('res:720p', rowsFor)).toContainEqual({ resolution: '720p', active: true, count: 0 });
	});
	it('offers the sizes, qualities and codecs the listed releases have', () => {
		const chips = Object.fromEntries(releaseSelects('res:1080p', rowsFor).map((chip) => [chip.kind, chip]));
		expect(chips.codec.options.map(({ count }) => count)).toEqual([1, 1]);
		expect(chips.quality.options).toHaveLength(2);
		expect(chips.size.options.reduce((sum, { count }) => sum + count, 0)).toBe(2);
		expect(chips.hdr).toBeUndefined();
		// A choice that leaves nothing stays in view, so it can be cleared.
		expect(releaseSelects('hdr:dv', rowsFor).find(({ kind }) => kind === 'hdr')?.chosen).toBe('dv');
	});
});

describe('episodes on the Usenet tab', () => {
	const read = createTvEpisodeReader({ season: 2, episodeCounts: { 1: 3, 2: 3 }, seasonCount: 2, anime: false });
	const posting = (title: string, isPack?: boolean) => ({ id: title, title, size: 9 * GB, ...(isPack === undefined ? {} : { isPack }) });
	// The episode search returns whole seasons too, unflagged, and the pack search can name another season.
	const postings = [posting('Show.S02E01.1080p.WEB'), posting('Show.S02E01E02.1080p.WEB'), posting('Show.S02.1080p.WEB'), posting('Show.S01.1080p.WEB', true)];
	const easynews = [{ path: 'abc.mkv/Show.S02E03.mkv', title: 'Show.S02E03.720p', size: GB }];
	const rows = mergeReleases(markPacks(postings, read), easynews);

	it('opens as many postings as each chip says, Easynews files included', () => {
		const chips = seasonChips(rows.map((each) => each.title), read, 3, null);
		expect(chips.map(({ label, count }) => [label, count])).toEqual([['All', undefined], ['Packs', 1], ['E01', 2], ['E02', 1], ['E03', 1], ['Other', 1]]);
		for (const { part, count } of chips.slice(1)) expect(releasesOf(rows, part as TvEpisodeFilter, read)).toHaveLength(count!);
		expect(releasesOf(rows, null, read)).toHaveLength(5);
	});
	it('marks as a season pack what the Packs chip lists', () => {
		expect(rows.filter((each) => each.isPack).map((each) => each.title)).toEqual(['Show.S02.1080p.WEB']);
	});
	it('leaves a film\'s postings as they came', () => {
		expect(markPacks(postings, null)).toEqual(postings);
	});
});
