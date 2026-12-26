import { describe, expect, it, vi } from 'vitest';
vi.mock('./providerApi', () => ({ cacheRequest: async () => ({}) }));
import type { LibraryItem } from './model';
import type { SearchResult } from './web/services/mediasearch';
import { describePlan, listedSeason, planSeasons, runSeasonPlan, type AddOutcome, type AskSeasons, type ShowSeasons } from './seasonAdder';

const hash = (letter: string) => letter.repeat(40);
const show: ShowSeasons = { imdbId: 'tt1', title: 'Some Show', episodeCounts: { 0: 2, 1: 4, 2: 4, 3: 4 } };
const pack = (letter: string, title: string, seasons: number[], videoCount: number, more = {}) => ({ hash: hash(letter), title, sizeMb: 1000, seasons, videoCount, rdAvailable: true, ...more });
const episode = (letter: string, number: number) => ({ hash: hash(letter), title: `Some.Show.S03E0${number}.1080p`, sizeMb: 100, rdAvailable: true, episodes: [number] });
const held = (filename: string, letter: string): LibraryItem => ({ id: letter, provider: 'rd', filename, title: filename, hash: hash(letter) }) as LibraryItem;
const none = { packs: [], episodes: {} };
const server = (packs: Record<number, ReturnType<typeof pack>[]>, episodes: Record<string, ReturnType<typeof episode>[]> = {}) =>
	vi.fn<AskSeasons>(async (seasons, mode) => seasons.map((season) => ({ ...none, season, ...(mode === 'packs' ? { packs: packs[season] ?? [] } : { episodes }) })));
const going = new AbortController().signal;
const nowait = async () => undefined;

describe('adding every season', () => {
	it('takes a pack where one is cached, single episodes where none is, and leaves what is held', async () => {
		const ask = server({ 2: [pack('b', 'Some.Show.S02.1080p', [2], 4)] }, { '1': [episode('c', 1)], '2': [episode('d', 2)] });
		const plan = await planSeasons(show, 'rd', [held('Some.Show.S01.1080p.WEB', 'a')], {}, ask);
		expect(plan.entries.map((entry) => [entry.season, entry.status])).toEqual([[1, 'held'], [2, 'pack'], [3, 'episodes']]);
		// Specials are nobody's "every season", and episodes are asked for only where no pack is.
		expect(ask.mock.calls).toEqual([[[1, 2, 3], 'packs'], [[3], 'episodes']]);
		expect(describePlan(plan)).toBe('Whole seasons: S02.\n2 single episodes of S03.\nAlready there: S01.');
		const added: string[] = [];
		const run = await runSeasonPlan(plan, async (each) => (added.push(each[0]), 'added'), () => undefined, going, nowait);
		expect(added).toEqual(['b', 'c', 'd']);
		expect(run).toEqual({ added: 3, missing: [3], refused: false });
	});

	it('adds a complete-series pack once for all its seasons', async () => {
		const whole = pack('e', 'Some.Show.S01-S03.1080p', [1, 2, 3], 12);
		const plan = await planSeasons(show, 'rd', [], {}, server({ 1: [whole], 2: [pack('b', 'Some.Show.S02.2160p', [2], 4), whole], 3: [whole] }));
		const add = vi.fn(async (): Promise<AddOutcome> => 'added');
		expect(await runSeasonPlan(plan, add, () => undefined, going, nowait)).toEqual({ added: 1, missing: [], refused: false });
		expect(add).toHaveBeenCalledTimes(1);
	});

	it('offers only what the service has cached, counting its own files', async () => {
		const plan = await planSeasons({ ...show, episodeCounts: { 1: 4, 2: 4 } }, 'tb', [], { tb: 'key' }, server({ 1: [pack('a', 'Some.Show.S01', [1], 4)], 2: [pack('b', 'Some.Show.S02', [2], 4)] }), async () => new Map([[hash('a'), 4], [hash('b'), 1]]));
		expect(plan.entries.map((entry) => entry.status)).toEqual(['pack', 'gap']);
	});

	it('goes on to the next release when one is not cached after all', async () => {
		const plan = await planSeasons({ ...show, episodeCounts: { 1: 4 } }, 'rd', [], {}, server({ 1: [pack('a', 'Some.Show.S01.A', [1], 4), pack('b', 'Some.Show.S01.B', [1], 4)] }));
		expect(await runSeasonPlan(plan, async (each) => (each === hash('a') ? 'uncached' : 'added'), () => undefined, going, nowait)).toEqual({ added: 1, missing: [], refused: false });
	});

	it('waits out a pause, and gives up on a longer refusal', async () => {
		const plan = await planSeasons(show, 'rd', [], {}, server({ 1: [pack('a', 'Some.Show.S01', [1], 4)], 2: [pack('b', 'Some.Show.S02', [2], 4)], 3: [pack('c', 'Some.Show.S03', [3], 4)] }));
		const waits: number[] = [];
		const wait = async (ms: number) => void waits.push(ms);
		const answers: AddOutcome[] = ['added', 'paused', 'added', 'added'];
		expect((await runSeasonPlan(plan, async () => answers.shift()!, () => undefined, going, wait)).added).toBe(3);
		expect(waits).toEqual([30_000]);
		const add = vi.fn(async (): Promise<AddOutcome> => 'paused');
		expect(await runSeasonPlan(plan, add, () => undefined, going, nowait)).toEqual({ added: 0, missing: [1, 2, 3], refused: true });
		expect(add).toHaveBeenCalledTimes(5);
	});

	it('stops when told to', async () => {
		const plan = await planSeasons(show, 'rd', [], {}, server({ 1: [pack('a', 'Some.Show.S01', [1], 4)], 2: [pack('b', 'Some.Show.S02', [2], 4)] }));
		const stop = new AbortController();
		const run = await runSeasonPlan(plan, async () => (stop.abort(), 'added'), () => undefined, stop.signal, nowait);
		expect(run.added).toBe(1);
		expect(run.missing).toContain(2);
	});
});

describe('adding from the listed releases', () => {
	const row = (letter: string, title: string, videoCount: number, more = {}) => ({ hash: hash(letter), title, videoCount, rdAvailable: true, files: [], ...more }) as unknown as SearchResult;
	const rows = [
		row('a', 'Some.Show.S01.1080p', 10),
		row('b', 'Какое-то шоу S01', 10),
		row('c', 'Some.Show.S01.720p', 9),
		row('d', 'Some.Show.S01.COMPLETE.Series', 40),
		row('e', 'Some.Show.S01E02.1080p', 1),
		row('f', 'Some.Show.S01E01.1080p', 1),
		row('0', 'Some.Show.S01E01.720p', 1),
		row('1', 'Some.Show.S02E03.1080p', 1),
		row('2', 'Some.Show.S01E04.1080p', 1, { rdAvailable: false }),
		row('3', 'release', 1, { files: [{ fileId: 1, filename: 'Some.Show.S01E05.mkv', filesize: 1 }] }),
	];
	const adds = async (plan: ReturnType<typeof listedSeason>, outcome: (each: string) => AddOutcome = () => 'added') => {
		const tried: string[] = [];
		const run = await runSeasonPlan(plan!, async (each) => (tried.push(each[0]), outcome(each[0])), () => undefined, going, nowait);
		return [tried.join(''), run.added, ...run.missing];
	};
	it('takes the first whole season that is really cached, and no dub', async () => {
		expect(await adds(listedSeason(rows, 'rd', true, 1, 10, new Set()))).toEqual(['a', 1]);
		expect(await adds(listedSeason(rows, 'rd', true, 1, 10, new Set()), (each) => (each === 'a' ? 'uncached' : 'added'))).toEqual(['ac', 1, 1]);
	});
	const files = (...episodes: string[]) => episodes.map((each, fileId) => ({ fileId, filename: `Some.Show.S01${each}.mkv`, filesize: 1 }));
	const numbered = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => `E${String(from + n).padStart(2, '0')}`);
	it('passes over a pack whose files show that episodes are missing', async () => {
		const partial = row('4', 'Some.Show.S01.2160p', 8, { files: files(...numbered(1, 8)) });
		const doubled = row('5', 'Some.Show.S01.1080p', 9, { files: files('E01E02', ...numbered(3, 10)) });
		// A name nobody can read may be the missing episode: only the count speaks for it.
		const unread = row('6', 'Some.Show.S01.720p', 10, { files: [...files(...numbered(1, 9)), { fileId: 10, filename: 'finale.mkv', filesize: 1 }] });
		expect(listedSeason([partial], 'rd', true, 1, 10, new Set())).toBeNull();
		expect(await adds(listedSeason([partial, doubled], 'rd', true, 1, 10, new Set()))).toEqual(['5', 1]);
		expect(await adds(listedSeason([unread], 'rd', true, 1, 10, new Set()))).toEqual(['6', 1]);
		// Holding the partial one leaves the season to add.
		expect(await adds(listedSeason([partial, doubled], 'rd', true, 1, 10, new Set([hash('4')])))).toEqual(['5', 1]);
	});
	it('puts a short pack nobody can read behind a whole one, and does not take it for the season', async () => {
		const odd = Array.from({ length: 8 }, (_, fileId) => ({ fileId, filename: `chapter-${'abcdefgh'[fileId]}.mkv`, filesize: 1 }));
		const short = row('7', 'Some.Show.S01.2160p', 8, { files: odd });
		const whole = row('8', 'Some.Show.S01.1080p', 10, { files: files(...numbered(1, 10)) });
		const plan = (rows: SearchResult[], has: string[] = []) => listedSeason(rows, 'rd', true, 1, 10, new Set(has.map(hash)));
		expect(await adds(plan([short, whole]))).toEqual(['8', 1]);
		expect(await adds(plan([short, whole]), (each) => (each === '8' ? 'uncached' : 'added'))).toEqual(['87', 1, 1]);
		expect(await adds(plan([short, whole], ['7']))).toEqual(['8', 1]);
		expect(plan([short, whole], ['8'])).toBeNull();
		// The one held already is no answer to the other being gone.
		expect(await adds(plan([short, whole], ['7']), () => 'uncached')).toEqual(['8', 0, 1]);
		// Alone it is still worth having, once, but the season is not complete with it.
		expect(await adds(plan([short]))).toEqual(['7', 1, 1]);
		expect(plan([short], ['7'])).toBeNull();
	});
	it('takes one release for each episode of this season, in order', async () => {
		expect(await adds(listedSeason(rows, 'rd', false, 1, 10, new Set()))).toEqual(['fe3', 3]);
	});
	it('offers nothing that the library has or the service lacks', async () => {
		expect(listedSeason(rows, 'rd', true, 1, 10, new Set([hash('a')]))).toBeNull();
		expect(await adds(listedSeason(rows, 'rd', false, 1, 10, new Set([hash('0')])))).toEqual(['e3', 2]);
		expect(listedSeason(rows, 'ad', false, 1, 10, new Set())).toBeNull();
	});
});
