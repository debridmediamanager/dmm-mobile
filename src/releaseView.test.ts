import { describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android', isTV: false } }));
vi.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined }));
import type { LibraryFile, LibraryItem } from './model';
import type { ReleaseTarget } from './releaseSearch';
import { fileToPlay, heldByHash, playsOn, refusedAdd, seasonChips, shownDespiteRd, sizeLine, sorter } from './releaseView';
import type { SearchResult } from './web/services/mediasearch';
import { createTvEpisodeReader } from './web/utils/tvEpisodes';

const movie: ReleaseTarget = { kind: 'movie', imdbId: 'tt1', title: 'Film' };
const season: ReleaseTarget = { kind: 'season', imdbId: 'tt2', title: 'Show', season: 2, episodeCounts: { 1: 3, 2: 3 }, seasonCount: 2, anime: false };
const none = { rd: false, ad: false, tb: false, pm: false, oc: false, dl: false, pt: false };
const row = (change: Partial<SearchResult>): SearchResult => ({ title: 'Film 1080p', fileSize: 1024, hash: 'a'.repeat(40), rdAvailable: false, adAvailable: false, tbAvailable: false, pmAvailable: false, ocAvailable: false, dlAvailable: false, files: [], noVideos: false, medianFileSize: 0, biggestFileSize: 0, videoCount: 0, ...change });
const file = (id: string, name: string, size = 1e9): LibraryFile => ({ id, name, size, selected: true }) as LibraryFile;
const item = { id: 'rd:1', provider: 'rd', filename: 'Show.S02', title: 'Show.S02', hash: 'a'.repeat(40), size: 3e9 } as LibraryItem;

describe('release page', () => {
	it('does not call every Real-Debrid refusal a pause', () => {
		// Real-Debrid answered 451 infringing_file to this one on 2026-12-26 and took another release 3 s later.
		expect(refusedAdd('rd', 'Real-Debrid', 'Big.Buck.Bunny.2008.x264.BDRip.1080p.mkv')).toContain('because of its name');
		expect(refusedAdd('rd', 'Real-Debrid', 'big-buck-bunny-2008-4k-60fps')).toContain('try again then');
		expect(refusedAdd('ad', 'AllDebrid', 'Show.S01.1080p.WEB-DL.H264-GRP')).toContain('not taking adds right now');
	});
	it('shows a release TorBox files under another hash as held, unless that is ambiguous', () => {
		const [added, listed] = ['8'.repeat(40), '5'.repeat(40)];
		const tb = (id: string, hash: string, altHashes: string[] = []) => ({ ...item, id, provider: 'tb', hash, altHashes }) as LibraryItem;
		const ids = (...rows: LibraryItem[]) => heldByHash(rows).get(added)?.map(({ id }) => id);
		expect(ids(tb('tb:1', listed, [added]))).toEqual(['tb:1']);
		expect(ids(tb('tb:1', listed, [added]), tb('tb:2', added))).toEqual(['tb:2']);
		expect(ids(tb('tb:1', listed, [added]), tb('tb:3', 'c'.repeat(40), [added]))).toBeUndefined();
		expect(ids({ ...item, hash: added }, tb('tb:1', listed, [added]))).toEqual(['rd:1', 'tb:1']);
	});
	it('plays from the first connected service that has it cached', () => {
		const both = row({ rdAvailable: true, tbAvailable: true });
		expect(playsOn(both, { ...none, tb: true, rd: true })).toBe('rd');
		expect(playsOn(both, { ...none, tb: true })).toBe('tb');
		expect(playsOn(both, { ...none, pm: true })).toBeNull();
	});

	it('does not play an archive that has no video in it, cached or not', () => {
		const packed = row({ rdAvailable: true, tbAvailable: true, archiveOnly: { rd: true } });
		expect(playsOn(packed, { ...none, rd: true })).toBeNull();
		expect(playsOn(packed, { ...none, rd: true, tb: true })).toBe('tb');
	});

	it('lists cached releases first, and the preferred ones first among them', () => {
		const rows = [row({ hash: 'b'.repeat(40), fileSize: 9000 }), row({ hash: 'c'.repeat(40), fileSize: 10, rdAvailable: true, title: 'Film 720p' }), row({ hash: 'd'.repeat(40), fileSize: 20, rdAvailable: true })];
		const order = (best: string) => sorter(movie, best, (term, list) => list.filter((r) => r.title.includes(term)))(rows).map((r) => r.hash[0]).join('');
		expect(order('')).toBe('dcb');
		expect(order('720p')).toBe('cdb');
	});

	it('counts releases per episode and keeps empty and unaired episodes in view', () => {
		const read = createTvEpisodeReader({ season: 2, episodeCounts: { 1: 3, 2: 3 }, seasonCount: 2, anime: false });
		const chips = seasonChips(['Show S02E01 1080p', 'Show S02E01 720p', 'Show S02 1080p'], read, 3, 3);
		expect(chips.map((chip) => [chip.label, chip.count])).toEqual([['All', undefined], ['Packs', 1], ['E01', 2], ['E02', 0], ['E03', 0]]);
		expect(chips[3]).toMatchObject({ empty: true, unaired: false });
		expect(chips[4]).toMatchObject({ unaired: true });
	});

	it('opens the picked episode of a pack, and asks when none is picked', () => {
		const files = [file('1', 'Show/Show.S02E01.mkv'), file('2', 'Show/Show.S02E02.mkv'), file('3', 'Show/readme.txt')];
		expect(fileToPlay(item, files, season, 2)?.id).toBe('2');
		expect(fileToPlay(item, files, season, null)).toBeNull();
		expect(fileToPlay(item, files, season, 3)).toBeUndefined();
		expect(fileToPlay(item, files, season, null, 'other/Show.S02E01.mkv')?.id).toBe('1');
	});

	it('says how many videos only once a provider has listed them', () => {
		expect(sizeLine(row({ videoCount: 1 }), movie)).toBe('1.0 GB');
		expect(sizeLine(row({ fileSize: 0 }), movie)).toBe('Size unknown');
	});

	it('keeps a name Real-Debrid refuses when TorBox can still bring it there', () => {
		const blocked = row({ title: 'Film.2024.1080p.WEB-DL.H264-GRP' });
		const ordinary = row({ title: 'Film 1080p' });
		expect(shownDespiteRd(ordinary, { ...none, rd: true })).toBe(true);
		expect(shownDespiteRd(blocked, { ...none, rd: true })).toBe(false);
		expect(shownDespiteRd({ ...blocked, tbAvailable: true }, { ...none, rd: true, tb: true })).toBe(true);
	});
});

describe('language names', () => {
	it('work without Intl.DisplayNames, which Hermes on Android lacks', async () => {
		const real = Intl.DisplayNames;
		vi.resetModules();
		// @ts-expect-error: as on the phone
		delete Intl.DisplayNames;
		try {
			const { languageOptions } = await import('./web/utils/trackLanguageOptions');
			const coverage = new Map([['a', { unit: 'video' as const, total: 1, unknown: 0, counts: { eng: 1, ger: 1, 'es-419': 1 } }]]);
			expect(languageOptions(coverage).map((option) => option.label)).toEqual(['English', 'German', 'Spanish (Latin America)']);
		} finally {
			Object.defineProperty(Intl, 'DisplayNames', { value: real, configurable: true, writable: true });
		}
	});
});
