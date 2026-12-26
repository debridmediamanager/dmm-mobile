import type { ProbeProvider } from './providerApi';
import { DMM_ORIGIN } from './tvLink';
import { bestPerTitle, groupHashlist, type HashlistGrouping } from './web/utils/hashlistGrouping';
import { hashlistFileUrl, HashlistNotPublishedError, isHashlistId, isLzUriSafe, readHashlistFragment, storedHashlistId } from './web/utils/hashlistSource';
import type { LibraryIdentification } from './web/utils/libraryIdentify';
import { filenameParse } from './web/utils/filenameParse';
import { getMediaId } from './web/utils/mediaId';
import { getTypeByName } from './web/utils/mediaType';
import getReleaseTags from './web/utils/score';
import { searchTerm, searchTextOf } from './web/utils/searchTerms';
import { fansubShaped, namedSeasons, SPANISH_CHAPTER } from './web/utils/seasonNaming';
import { FANSUB_SEASON, parseTvEpisode } from './web/utils/tvEpisodes';
import { uniqueByHash } from './web/utils/uniqueByHash';
import { isBtih } from './validation';

/** DMM web's /hashlists and /hashlist: published lists, a shared list opened from its link, and what each row is. */

interface Answer {
	status: number;
	json(): Promise<unknown>;
	text(): Promise<string>;
}
type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<Answer>;
const defaultFetch = fetch as unknown as Fetch;

export interface HashlistRow {
	hash: string;
	filename: string;
	bytes: number;
	mediaType: 'movie' | 'tv';
	/** "Title (Year)", "Show ➡️ S01", or the file name. */
	title: string;
	info: { title?: string };
	score: number;
	seasonPack: boolean;
}
export interface Hashlist {
	title: string;
	torrents: { filename: string; hash: string; bytes: number }[];
}

/** The published lists' file names; there are thousands, named by id only. */
export async function fetchListNames(fetcher: Fetch = defaultFetch): Promise<string[]> {
	const response = await fetcher(`${DMM_ORIGIN}/api/hashlists/names`);
	if (response.status !== 200) throw new Error(`The hash lists could not be read (${response.status}).`);
	const { names } = (await response.json()) as { names?: unknown };
	return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : [];
}

const fragmentOfPage = (html: string): string => /src="https:\/\/debridmediamanager\.com\/hashlist#([^"]+)"/.exec(html)?.[1] ?? '';

/** A published page's list, as the fragment DMM web opens. */
export async function fetchListPage(name: string, fetcher: Fetch = defaultFetch): Promise<string> {
	const response = await fetcher(hashlistFileUrl(name));
	const fragment = response.status === 200 ? fragmentOfPage(await response.text()) : '';
	if (!fragment) throw new Error('This hash list could not be read.');
	return fragment;
}

export type HashlistLink = { fragment: string } | { page: string };

/** A shared list's link (debridmediamanager.com/hashlist#… or hashlists.debridmediamanager.com/<id>), or null for anything else. */
export function parseHashlistLink(text: string | null | undefined): HashlistLink | null {
	const link = text?.trim() ?? '';
	const shared = /^https?:\/\/[^/?#]+\/hashlist\/?(?:\?[^#]*)?#(.+)$/i.exec(link)?.[1] ?? /^dmm-library:\/\/hashlist#(.+)$/i.exec(link)?.[1];
	if (shared) return storedHashlistId(shared) || isLzUriSafe(shared) ? { fragment: shared } : null;
	const page = /^https?:\/\/hashlists\.debridmediamanager\.com\/([0-9a-f-]+)(?:\.html)?\/?(?:[?#].*)?$/i.exec(link)?.[1];
	return page && isHashlistId(page) ? { page: `${page.toLowerCase()}.html` } : null;
}

let blocklist: Promise<Set<string>> | null = null;
/** DMM's takedowns. Out of reach, it hides nothing and is asked for again next time. */
export const fetchBlocked = (fetcher: Fetch = defaultFetch): Promise<Set<string>> =>
	(blocklist ??= fetcher(`${DMM_ORIGIN}/api/takedown/blocklist`)
		.then(async (response) => {
			if (response.status !== 200) throw new Error();
			const { hashes } = (await response.json()) as { hashes?: unknown };
			return new Set(Array.isArray(hashes) ? hashes.map((hash) => String(hash).toLowerCase()) : []);
		})
		.catch(() => {
			blocklist = null;
			return new Set<string>();
		}));

/** The list a fragment holds or names. Rows need a hash and a name; one hash is one row. */
export async function openHashlist(fragment: string, blocked: () => Promise<Set<string>> = fetchBlocked): Promise<Hashlist> {
	let parsed: unknown;
	try {
		const [text, hidden] = await Promise.all([readHashlistFragment(fragment), blocked()]);
		parsed = JSON.parse(text);
		const list = (Array.isArray(parsed) ? { title: 'Hash list', torrents: parsed } : parsed) as { title?: unknown; torrents?: unknown };
		if (!Array.isArray(list.torrents)) throw new SyntaxError();
		const rows = (list.torrents as Record<string, unknown>[]).flatMap((row) => {
			const hash = String(row?.hash ?? '').toLowerCase();
			return isBtih(hash) && !hidden.has(hash) ? [{ hash, filename: String(row.filename || hash), bytes: Number(row.bytes) || 0 }] : [];
		});
		return { title: String(list.title || 'Hash list'), torrents: uniqueByHash(rows) };
	} catch (error) {
		if (error instanceof HashlistNotPublishedError) throw new Error('This hash list is still being published. Try again in a minute or two.');
		if (error instanceof SyntaxError) throw new Error('This is not a hash list, or its link was cut short.');
		throw error;
	}
}

/** DMM web's rule: a named season and no single episode. "Series 1.2of5" is one episode; a fansub's batch is a pack. */
export function isSeasonPack(filename: string): boolean {
	const season = namedSeasons(filename).values().next().value;
	if (season === undefined || /\b\d+of\d+\b/i.test(filename) || SPANISH_CHAPTER.test(filename)) return false;
	const fansub = fansubShaped(filename) && FANSUB_SEASON.exec(filename);
	if (fansub && !fansub[4]) return false;
	return parseTvEpisode(filename, { season, episodeCounts: {}, seasonCount: 0, anime: false }).kind === 'pack';
}

export function describeRow(torrent: Hashlist['torrents'][number]): HashlistRow {
	const mediaType = getTypeByName(torrent.filename);
	const info = mediaType === 'tv' ? filenameParse(torrent.filename, true) : filenameParse(torrent.filename);
	return {
		...torrent,
		mediaType,
		info: info as { title?: string },
		title: getMediaId(info, mediaType, false) || torrent.filename,
		score: getReleaseTags(torrent.filename, torrent.bytes / 1024 ** 3).score,
		seasonPack: isSeasonPack(torrent.filename),
	};
}

/** Reading a name costs a fraction of a millisecond and a list can hold 100,000: in slices, so the screen stays usable. */
export async function describeRows(torrents: Hashlist['torrents'], onProgress: (rows: HashlistRow[]) => void, stopped: () => boolean): Promise<HashlistRow[]> {
	const rows: HashlistRow[] = [];
	let slice = Date.now();
	let published = slice;
	for (const torrent of torrents) {
		rows.push(describeRow(torrent));
		if (Date.now() - slice < 40) continue;
		if (stopped()) return rows;
		if (Date.now() - published > 1000) {
			onProgress(rows.slice());
			published = Date.now();
		}
		await new Promise((resolve) => setTimeout(resolve, 0));
		slice = Date.now();
	}
	return rows;
}

export interface HashlistFilter {
	query: string;
	kind: 'all' | 'movie' | 'tv';
	packsOnly: boolean;
	perTitle: boolean;
	/** Rows to leave out: what the library held when the list opened. */
	held: ReadonlySet<string>;
	/** Only these, when some provider said what it holds. */
	cached: ReadonlySet<string> | null;
	fakes: ReadonlySet<string>;
	/** One title's releases. */
	titleKey: string | null;
	sort: 'title' | 'largest' | 'smallest' | 'list';
}

export const groupRows = (rows: readonly HashlistRow[], named: Readonly<Record<string, LibraryIdentification>> = {}): HashlistGrouping => groupHashlist(rows, named);

export function filterRows(rows: readonly HashlistRow[], filter: HashlistFilter, grouping: HashlistGrouping): HashlistRow[] {
	const words = filter.query.trim().split(/\s+/).filter(Boolean).map(searchTerm);
	const said = words.filter((term) => !term.blank);
	const terms = said.length ? said : words;
	let shown = rows.filter((row) => {
		// A list of one is that release, held or not.
		if (rows.length > 1 && filter.held.has(row.hash)) return false;
		if (filter.fakes.has(row.hash) || (filter.packsOnly && !row.seasonPack) || (filter.cached && !filter.cached.has(row.hash))) return false;
		if (filter.titleKey !== null && grouping.keyOf.get(row.hash) !== filter.titleKey) return false;
		if (filter.kind !== 'all' && grouping.kindOf.get(row.hash) !== filter.kind) return false;
		if (!terms.length) return true;
		const text = searchTextOf(row, row.filename);
		return terms.every((term) => term.matches(text));
	});
	if (filter.perTitle && filter.titleKey === null) shown = bestPerTitle(shown, grouping.keyOf);
	if (filter.sort === 'list') return shown;
	if (filter.sort === 'title') return shown.sort((a, b) => a.title.localeCompare(b.title) || b.bytes - a.bytes);
	return shown.sort((a, b) => (filter.sort === 'largest' ? b.bytes - a.bytes : a.bytes - b.bytes));
}

export type DmmCacheService = 'rd' | 'ad' | 'dl';
const RECORD_BATCH = 500;
const refusal = async (response: Answer): Promise<string> => {
	const body = (await response.json().catch(() => null)) as { error?: unknown; errorMessage?: unknown } | null;
	const text = String(body?.error ?? body?.errorMessage ?? `DMM answered ${response.status}.`);
	// Its first sentence: the rest points tools at the sponsor API.
	return /^.*?\.(?=\s|$)/.exec(text)?.[0] ?? text;
};

let challenge: Promise<{ token: string; hash: string }> | null = null;
/** DMM's availability token, one request for the providers checked at once. */
const availabilityToken = (sponsor: Record<string, string>, fetcher: Fetch): Promise<{ token: string; hash: string }> =>
	(challenge ??= fetcher(`${DMM_ORIGIN}/api/challenge`, { headers: sponsor })
		.then(async (response) => {
			if (response.status !== 200) throw new Error(await refusal(response));
			return (await response.json()) as { token: string; hash: string };
		})
		.finally(() => void (challenge = null)));

/** What DMM has recorded as cached with a playable video on the providers that cannot be asked. Only DMM's own pages get the token today; its refusal is shown. */
export async function recordedAsCached(service: DmmCacheService, hashes: readonly string[], sponsorToken: string | null, fetcher: Fetch = defaultFetch): Promise<string[]> {
	const sponsor: Record<string, string> = sponsorToken ? { 'x-dmm-sponsor': sponsorToken } : {};
	const { token, hash } = await availabilityToken(sponsor, fetcher);
	const cached: string[] = [];
	for (let at = 0; at < hashes.length; at += RECORD_BATCH) {
		const response = await fetcher(`${DMM_ORIGIN}/api/availability/playable`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...sponsor },
			body: JSON.stringify({ dmmProblemKey: token, solution: hash, service, hashes: hashes.slice(at, at + RECORD_BATCH) }),
		});
		if (response.status !== 200) throw new Error(await refusal(response));
		cached.push(...(((await response.json()) as { cached?: string[] }).cached ?? []));
	}
	return cached.map((hash) => hash.toLowerCase());
}

export const probes = (provider: string): provider is ProbeProvider => provider === 'tb' || provider === 'pm' || provider === 'oc';

/** Real-Debrid stops an account's adds after a few in a row; DMM web spaces a list's by a minute. */
export const RD_SPACING_MS = 60_000;
