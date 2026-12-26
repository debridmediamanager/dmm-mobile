import { readFileSync } from 'node:fs';
import lzString from 'lz-string';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));

import { describeRow, fetchBlocked, fetchListNames, fetchListPage, filterRows, groupRows, isSeasonPack, openHashlist, parseHashlistLink, recordedAsCached, type HashlistFilter } from './hashlists';
import { SearchUnavailable } from './searchToken';
import { hashlistUrl } from './share';
import type { LibraryItem } from './model';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./test/fixtures/${name}-2026-12-26.json`, import.meta.url), 'utf8'));
const answer = (body: unknown, status = 200) => ({ status, json: async () => body, text: async () => String(body) });
const nothingBlocked = async () => new Set<string>();
const ID = '00039574-d731-4ec8-b1ca-81aef3e95e21';
const H = (n: number) => String(n).repeat(40);

afterEach(() => vi.unstubAllGlobals());

describe('hash list links', () => {
	it('opens what the app and DMM web share, and nothing else', async () => {
		const shared = hashlistUrl('Mine', [{ filename: 'Film.2020.mkv', hash: H(1), size: 5 } as LibraryItem]);
		const link = parseHashlistLink(` ${shared} `) as { fragment: string };
		expect(await openHashlist(link.fragment, nothingBlocked)).toEqual({ title: 'Mine', torrents: [{ filename: 'Film.2020.mkv', hash: H(1), bytes: 5 }] });
		expect(parseHashlistLink(`https://debridmediamanager.com/hashlist#id=${ID}`)).toEqual({ fragment: `id=${ID}` });
		expect(parseHashlistLink(`https://hashlists.debridmediamanager.com/${ID}.html`)).toEqual({ page: `${ID}.html` });
		expect(parseHashlistLink(`https://hashlists.debridmediamanager.com/${ID}`)).toEqual({ page: `${ID}.html` });
		for (const text of [undefined, '', 'https://debridmediamanager.com/hashlist', 'https://debridmediamanager.com/hashlist#id=../x', 'magnet:?xt=urn:btih:1', 'https://example.com/#abc', 'https://hashlists.debridmediamanager.com/about']) expect(parseHashlistLink(text)).toBeNull();
	});
	it('reads a published page', async () => {
		const urls: string[] = [];
		const { names } = fixture('dmm-hashlist-names');
		expect(await fetchListNames(async () => answer({ names }))).toEqual(names);
		const fragment = await fetchListPage(names[1], async (url) => (urls.push(url), answer(fixture('dmm-hashlist-page').page)));
		expect(urls).toEqual([`https://raw.githubusercontent.com/debridmediamanager/hashlists/main/${names[1]}`]);
		const list = await openHashlist(fragment, nothingBlocked);
		expect(list.torrents).toHaveLength(12);
		await expect(fetchListPage('x.html', async () => answer('', 404))).rejects.toThrow('could not be read');
	});
	it('says a new list is still being published, and what is no list', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
		await expect(openHashlist(`id=${ID}`, nothingBlocked)).rejects.toThrow('still being published');
		await expect(openHashlist('abc', nothingBlocked)).rejects.toThrow('not a hash list');
	});
	it('takes a bare array, drops bad rows, repeats and takedowns', async () => {
		const rows = [{ filename: 'A.mkv', hash: H(1).toUpperCase(), bytes: 1 }, { filename: 'A2.mkv', hash: H(1), bytes: 1 }, { filename: 'B', hash: 'no' }, null, { filename: 'C', hash: H(2), bytes: 1 }];
		const list = await openHashlist(lzString.compressToEncodedURIComponent(JSON.stringify(rows)), async () => new Set([H(2)]));
		expect(list.torrents).toEqual([{ filename: 'A.mkv', hash: H(1), bytes: 1 }]);
	});
	it('hides nothing while the takedowns cannot be read, and asks again', async () => {
		expect((await fetchBlocked(async () => answer({}, 500))).size).toBe(0);
		expect((await fetchBlocked(async () => answer({ hashes: ['AB'] }))).has('ab')).toBe(true);
	});
});

describe('rows', () => {
	const rows = [
		{ hash: H(1), filename: 'Film.One.2020.1080p.BluRay.REMUX.mkv', bytes: 30e9 },
		{ hash: H(2), filename: 'Film.One.2020.720p.WEB.mkv', bytes: 2e9 },
		{ hash: H(3), filename: 'Some.Show.S01.1080p.WEB', bytes: 20e9 },
		{ hash: H(4), filename: 'Some.Show.S01E02.1080p.WEB.mkv', bytes: 1e9 },
	].map(describeRow);
	const base: HashlistFilter = { query: '', kind: 'all', packsOnly: false, perTitle: false, held: new Set(), cached: null, fakes: new Set(), titleKey: null, sort: 'list' };
	const show = (filter: Partial<HashlistFilter>, named = {}) => filterRows(rows, { ...base, ...filter }, groupRows(rows, named)).map((row) => rows.indexOf(row) + 1);

	it('tells packs from episodes', () => {
		expect(rows.map((row) => row.seasonPack)).toEqual([false, false, true, false]);
		expect(isSeasonPack('Show Series 1.2of5')).toBe(false);
		expect(isSeasonPack('[Group] Show S2 - 15 [1080p]')).toBe(false);
	});
	it('filters by name, type, pack, cache, title and what the library holds', () => {
		expect(show({})).toEqual([1, 2, 3, 4]);
		expect(show({ query: 'one 1080p' })).toEqual([1]);
		expect(show({ kind: 'tv' })).toEqual([3, 4]);
		expect(show({ packsOnly: true })).toEqual([3]);
		expect(show({ perTitle: true })).toEqual([1, 3]);
		expect(show({ cached: new Set([H(2)]) })).toEqual([2]);
		expect(show({ held: new Set([H(1)]), fakes: new Set([H(4)]) })).toEqual([2, 3]);
		expect(show({ sort: 'smallest' })).toEqual([4, 2, 3, 1]);
		const named = { [H(1)]: { imdbId: 'tt1', title: 'Film One', year: 2020, kind: 'movie' as const } };
		expect(show({ titleKey: 'tt1' }, named)).toEqual([1, 2]);
	});
	it('keeps a list of one that the library holds', () => {
		expect(filterRows([rows[0]], { ...base, held: new Set([H(1)]) }, groupRows([rows[0]]))).toHaveLength(1);
	});
});

it('reads a name with a language in it on Hermes, which has no toSorted (list 48d21c03, 2026-12-26)', async () => {
	const native = Object.getOwnPropertyDescriptor(Array.prototype, 'toSorted')!;
	delete (Array.prototype as { toSorted?: unknown }).toSorted;
	try {
		await import('./polyfills');
		expect(describeRow({ hash: H(1), filename: 'The.Bikeriders.2024.MULTi.VFQ.HDR.2160p.WEB.H265-FW.mkv', bytes: 1 }).title).toBe('The Bikeriders (2024)');
		const kept = [2, 1];
		expect([kept.toSorted(), kept]).toEqual([[1, 2], [2, 1]]);
	} finally {
		Object.defineProperty(Array.prototype, 'toSorted', native);
	}
});

describe('what DMM recorded as cached', () => {
	it('sends the page’s contract with the sponsorship, 500 hashes at a time', async () => {
		const calls: { url: string; init?: { body?: string; headers?: Record<string, string> } }[] = [];
		const hashes = Array.from({ length: 501 }, (_, n) => n.toString(16).padStart(40, '0'));
		const cached = await recordedAsCached('rd', hashes, 'sponsor', async (url, init) => {
			calls.push({ url, init });
			return answer({ cached: [JSON.parse(init!.body!).hashes[0]] });
		}, async () => ['k', 's']);
		expect(cached).toEqual([hashes[0], hashes[500]]);
		expect(calls.every(({ init }) => init?.headers?.['x-dmm-sponsor'] === 'sponsor')).toBe(true);
		expect(JSON.parse(calls[0].init!.body!)).toMatchObject({ dmmProblemKey: 'k', solution: 's', service: 'rd' });
	});
	it('shows DMM’s refusal in its own words', async () => {
		await expect(recordedAsCached('ad', [H(1)], null, async () => answer({ error: 'Authentication error' }, 403), async () => ['k', 's'])).rejects.toThrow('Authentication error');
		await expect(recordedAsCached('ad', [H(1)], null, async () => answer({}), async () => { throw new SearchUnavailable(); })).rejects.toThrow('does not share its cache records');
	});
});
