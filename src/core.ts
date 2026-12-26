import type { LibraryItem, LibraryStatus, MediaType, ProviderId, SortMode } from './model';

/** DMM web's library status filters (`?status=`), plus 'all'. */
export type LibraryView = 'all' | 'inprogress' | 'slow' | 'failed' | 'uncached' | 'rdblocked' | 'samehash' | 'sametitle' | 'uniquetitle' | 'selected';

export interface LibraryQuery {
	search: string;
	provider: ProviderId | 'all';
	view: LibraryView;
	media: MediaType | 'all';
	sort: SortMode;
	/** One title group (a "N same title" chip). */
	titleKey?: string;
	/** One provider:hash group (a "N same hash" chip). */
	hashKey?: string;
	selected?: ReadonlySet<string>;
}

export const EMPTY_QUERY: LibraryQuery = {
	search: '',
	provider: 'all',
	view: 'all',
	media: 'all',
	sort: 'newest',
};

const VIDEO = /\.(mkv|mp4|avi|m4v|mov|wmv|ts|m2ts|webm|mpg|mpeg|flv|vob|iso)$/i;
export const isVideoName = (name: string): boolean => VIDEO.test(name);

/** A dated episode: "Show.2024.05.12". */
const DATED = /\b((?:19|20)\d{2})[.\-_ ](\d{2})[.\-_ ](\d{2})\b/;

const mediaTypes = new WeakMap<object, MediaType>();
/** With the type the key was made for: a type set by hand changes it. */
const titleKeys = new WeakMap<object, { type: MediaType; key: string }>();

type TypedRow = Pick<LibraryItem, 'filename' | 'files'> & Partial<Pick<LibraryItem, 'id' | 'provider' | 'hash'>>;

/** Types set by hand (src/typeOverrides.ts keeps them), by release, so a reinserted torrent's new row keeps its type. */
let typesByHand: ReadonlyMap<string, MediaType> = new Map();
export const setTypesByHand = (types: ReadonlyMap<string, MediaType>): void => {
	typesByHand = types;
};
export const releaseKey = (item: TypedRow): string => (item.hash ? `${item.provider}:${item.hash}` : item.id ?? '');

/** The type set by hand, else DMM web's getTypeByNameAndFileCount, then 'other' when the known files hold no video. Cached per row. */
export function mediaTypeOf(item: TypedRow): MediaType {
	const byHand = typesByHand.size ? typesByHand.get(releaseKey(item)) : undefined;
	if (byHand) return byHand;
	let type = mediaTypes.get(item);
	if (!type) mediaTypes.set(item, (type = guessMediaType(item)));
	return type;
}

function guessMediaType(item: Pick<LibraryItem, 'filename' | 'files'>): MediaType {
	if (item.files.length > 0 && !item.files.some((file) => isVideoName(file.name))) return 'other';
	const name = item.filename;
	return /(season|episode)s?.?\d/i.test(name) ||
		/[se]\d\d/i.test(name) ||
		/\b(tv|complete)/i.test(name) ||
		/\b(saison|stage).?\d/i.test(name) ||
		/[a-z]\s?-\s?\d{2,4}\b/.test(name) ||
		/\d{2,4}\s?-\s?\d{2,4}\b/.test(name) ||
		// "S2 - 10", "(2024) - 10", "1x05" and dated episodes.
		/\bs\d{1,2}\s-\s\d{1,4}\b/i.test(name) ||
		/[)\]]\s?-\s?\d{1,4}\b/.test(name) ||
		/\b\d{1,2}x\d{2,3}\b/i.test(name) ||
		DATED.test(name)
		? 'tv'
		: 'movie';
}

export const normalizeTitle = (value: string): string =>
	value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * The release's title: the name up to its year, season or resolution tag.
 * ponytail: web parses with video-filename-parser; this cut agrees on scene names but
 * can split oddly named releases into separate groups. Port the parser if that shows.
 */
export function parsedTitle(filename: string): string {
	const spaced = filename.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[._]+/g, ' ');
	const cut = spaced.search(/[\s([]((19|20)\d{2}|s\d{1,2}(e\d{1,3})?|season\s?\d+|\d{3,4}p|complete)\b/i);
	return normalizeTitle(cut > 0 ? spaced.slice(0, cut) : spaced) || normalizeTitle(filename);
}

/** What to search for to find another copy of a release: its title, spaced, with a film's year. */
export function searchName(filename: string): string {
	const spaced = filename.replace(/^\s*\[[^\]]*\]\s*/, '').replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[._]+/g, ' ');
	const cut = spaced.search(/[\s([]((19|20)\d{2}|s\d{1,2}(e\d{1,3})?|season\s?\d+|\d{3,4}p|complete)\b/i);
	return ((cut > 0 ? spaced.slice(0, cut) : spaced).replace(/\s-\s\d+.*$/, '').trim() || filename).replace(/\s+/g, ' ');
}

/**
 * What DMM web adds to a title: a film's year, a show's season and episode ("Title ➡️ S03E09").
 * An episode always lands in the key, however it is numbered, so two episodes are never one title's copies.
 */
function titleSuffix(filename: string, mediaType: MediaType): string {
	if (mediaType === 'movie') return filename.match(/\b(19|20)\d{2}\b/)?.[0] ?? '';
	const both = filename.match(/\bs(\d{1,2})[\s.]?e(\d{1,3})/i) ?? filename.match(/\b(\d{1,2})x(\d{2,3})\b/i);
	if (both) return `s${Number(both[1])}e${Number(both[2])}`;
	const date = filename.match(DATED);
	if (date) return `${date[1]}-${date[2]}-${date[3]}`;
	const season = filename.match(/\bs(\d{1,2})\b/i) ?? filename.match(/\bseason[\s.]?(\d{1,2})/i);
	// "E05", "Episode 5", or an absolute number after a dash ("Title - 27", "S2 - 10"); not the start of a range or
	// list ("E01-E09", "Season 1 - 2 - 3"), nor its end: that is a pack.
	const episode =
		filename.match(/(?<![-~]\s?)\be(?:pisode)?[\s.]?(\d{1,4})\b(?!\s?[-~]\s?(?:e|ep)?\d)/i) ??
		filename.match(/(?<!-\s?\d{1,4}\s?)\s-\s?(\d{1,4})\b(?!\s?[-~]\s?\d)/);
	return `${season ? `s${Number(season[1])}` : ''}${episode ? `e${Number(episode[1])}` : ''}`;
}

export const titleKeyOf = (item: LibraryItem): string => {
	const type = mediaTypeOf(item);
	let made = titleKeys.get(item);
	if (made?.type !== type) titleKeys.set(item, (made = { type, key: `${type}:${parsedTitle(item.filename)}:${titleSuffix(item.filename, type)}` }));
	return made!.key;
};

/** Same-hash identity is per provider: one copy each on RD and PM is not a duplicate. */
export const hashKeyOf = (item: Pick<LibraryItem, 'provider' | 'hash'>): string => `${item.provider}:${item.hash}`;

export interface LibraryGrouping {
	titleCounts: Map<string, number>;
	hashCounts: Map<string, number>;
	/** Bytes with each provider:hash counted once. */
	totalBytes: number;
}

export function groupLibrary(items: readonly LibraryItem[]): LibraryGrouping {
	const titleCounts = new Map<string, number>();
	const hashCounts = new Map<string, number>();
	let totalBytes = 0;
	for (const item of items) {
		// A hash-only placeholder name says nothing about the title.
		if (!/^magnet/i.test(item.filename)) {
			const key = titleKeyOf(item);
			titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
		}
		if (!item.hash) {
			totalBytes += item.size;
			continue;
		}
		const key = hashKeyOf(item);
		const count = (hashCounts.get(key) ?? 0) + 1;
		hashCounts.set(key, count);
		if (count === 1) totalBytes += item.size;
	}
	return { titleCounts, hashCounts, totalBytes };
}

// Real-Debrid's filename filter, re-measured 2026-10-14 (DMM web src/utils/deInfringe.ts).
const RD_BLOCKED_EXACT_CASE = /WEB-DL|WEB\.(?:x264|H264)/;
const RD_BLOCKED_ANY_CASE = /(?:web|bd|hd|dvd)rip|bluray\.x264|p\.bluray\.dts|hdtv\.(?:x264|xvid)/i;
export const isRdBlockedName = (name: string): boolean => RD_BLOCKED_EXACT_CASE.test(name) || RD_BLOCKED_ANY_CASE.test(name);

const SLOW_AFTER_MS = 20 * 60 * 1000;

/** Downloading for 20 minutes with no seeders. A web download has no swarm, so it is never slow. */
export function isSlow(item: LibraryItem, now = Date.now()): boolean {
	if (item.kind === 'web' || item.status !== 'downloading' || item.seeders !== 0) return false;
	// ponytail: RD's "Z" timestamps are Paris wall time; web corrects that, here an RD row reads up to 2 h younger.
	return now - new Date(item.added).getTime() >= SLOW_AFTER_MS;
}

const isInProgress = (item: LibraryItem): boolean => item.status === 'downloading' || item.status === 'waiting';

/** DMM web's quickSearchLibrary: every space-separated word must match the filename (as a regex), id, hash or provider status. */
export function searchMatcher(query: string): (item: LibraryItem) => boolean {
	const words = query.split(' ').filter(Boolean).map((word) => {
		const q = word.toLowerCase();
		let pattern: RegExp | null = null;
		try {
			pattern = new RegExp(q, 'i');
		} catch {
			pattern = null;
		}
		return { q, pattern };
	});
	return (item) => {
		const providerId = item.id.slice(item.id.indexOf(':') + 1).toLowerCase();
		return words.every(({ q, pattern }) =>
			`${item.provider}:` === q || item.provider === q || providerId === q || item.hash === q || item.serviceStatus.toLowerCase() === q ||
			(pattern !== null && (pattern.test(item.filename) || pattern.test(item.title)))
		);
	};
}

export const matchesSearch = (item: LibraryItem, query: string): boolean => searchMatcher(query)(item);

export function filterAndSortLibrary(
	items: readonly LibraryItem[],
	query: LibraryQuery,
	grouping: LibraryGrouping = groupLibrary(items),
	now = Date.now()
): LibraryItem[] {
	return filterLibrary(sortLibrary(items, query.sort), query, grouping, now);
}

/** Sorted by status, what needs a look comes first. */
const STATUS_ORDER: readonly LibraryStatus[] = ['error', 'waiting', 'downloading', 'finished'];

/**
 * Sorts once per sort change; filtering keeps the order, so a keystroke only filters.
 * Keys are read once per row: comparing parsed dates or localeCompare inside the comparator
 * took seconds on 7,205 rows on a Pixel 6 (2026-11-09).
 */
export function sortLibrary(items: readonly LibraryItem[], sort: SortMode): LibraryItem[] {
	const keyed = items.map((item) => {
		switch (sort) {
			case 'title':
				return { item, a: item.title.toLowerCase(), b: 0 };
			case 'size':
				return { item, a: -item.size, b: item.title.toLowerCase() };
			case 'status':
				return { item, a: STATUS_ORDER.indexOf(item.status), b: item.title.toLowerCase() };
			case 'progress':
				return { item, a: item.progress, b: item.title.toLowerCase() };
			case 'oldest':
				return { item, a: Date.parse(item.added) || 0, b: 0 };
			default:
				return { item, a: -(Date.parse(item.added) || 0), b: 0 };
		}
	});
	keyed.sort((x, y) => (x.a < y.a ? -1 : x.a > y.a ? 1 : x.b < y.b ? -1 : x.b > y.b ? 1 : 0));
	return keyed.map((entry) => entry.item);
}

/** The query's filters, in the order the rows came. */
export function filterLibrary(
	items: readonly LibraryItem[],
	query: LibraryQuery,
	grouping: LibraryGrouping = groupLibrary(items),
	now = Date.now()
): LibraryItem[] {
	const search = query.search.trim();
	const matches = search ? searchMatcher(search) : null;
	return items.filter((item) => {
		if (query.provider !== 'all' && item.provider !== query.provider) return false;
		if (query.media !== 'all' && mediaTypeOf(item) !== query.media) return false;
		if (query.titleKey && titleKeyOf(item) !== query.titleKey) return false;
		if (query.hashKey && hashKeyOf(item) !== query.hashKey) return false;
		switch (query.view) {
			case 'inprogress':
				if (!isInProgress(item)) return false;
				break;
			case 'slow':
				if (!isSlow(item, now)) return false;
				break;
			case 'failed':
				if (item.status !== 'error') return false;
				break;
			case 'uncached':
				if (!item.uncached) return false;
				break;
			case 'rdblocked':
				if (item.provider !== 'rd' || !isRdBlockedName(item.filename)) return false;
				break;
			case 'samehash':
				if (!item.hash || (grouping.hashCounts.get(hashKeyOf(item)) ?? 0) < 2) return false;
				break;
			case 'sametitle':
				if ((grouping.titleCounts.get(titleKeyOf(item)) ?? 0) < 2) return false;
				break;
			case 'uniquetitle':
				if (grouping.titleCounts.get(titleKeyOf(item)) !== 1) return false;
				break;
			case 'selected':
				if (!query.selected?.has(item.id)) return false;
				break;
		}
		return !matches || matches(item);
	});
}

/** Why a bulk delete or reinsert of these rows cannot start, or null when it can. */
export function bulkBlocker(action: 'delete' | 'reinsert', rows: readonly LibraryItem[]): { title: string; message: string } | null {
	if (rows.length === 0) return { title: `Nothing to ${action}`, message: `No items are shown, so there is nothing to ${action}.` };
	if (action === 'delete' || rows.some((item) => item.reinsertable)) return null;
	return { title: 'Nothing to reinsert', message: 'Premiumize, Offcloud, Debrid-Link and put.io have no reinsert, TorBox reannounces only active torrents, and AllDebrid restarts only failed ones.' };
}

/** What put.io does with deleted files depends on a setting of the account, so a delete says it first. */
export const deleteNote = (rows: readonly LibraryItem[]): string =>
	rows.some((item) => item.provider === 'pt') ? " put.io moves the files to its trash, or deletes them for good if its trash is off." : '';

export type DuplicateRule = 'smaller' | 'bigger' | 'older' | 'newer';

/** For each title group, keep one row and return the rest. `rule` names what gets deleted. */
export function duplicatesToDelete(items: readonly LibraryItem[], rule: DuplicateRule): LibraryItem[] {
	const keep = new Map<string, LibraryItem>();
	const doomed: LibraryItem[] = [];
	const time = (item: LibraryItem) => new Date(item.added).getTime();
	// true when the candidate should be kept instead of the current keeper
	const prefer: Record<DuplicateRule, (kept: LibraryItem, candidate: LibraryItem) => boolean> = {
		smaller: (kept, candidate) => candidate.size > kept.size,
		bigger: (kept, candidate) => candidate.size < kept.size,
		older: (kept, candidate) => time(candidate) > time(kept),
		newer: (kept, candidate) => time(candidate) < time(kept),
	};
	for (const item of items) {
		const key = titleKeyOf(item);
		const kept = keep.get(key);
		if (!kept) keep.set(key, item);
		else if (prefer[rule](kept, item)) {
			doomed.push(kept);
			keep.set(key, item);
		} else doomed.push(item);
	}
	return doomed;
}

/** Finished rows sharing a hash on one provider: one of each group is kept with every file of the others, which are then deleted. */
export function sameHashMergeGroups(items: readonly LibraryItem[]): LibraryItem[][] {
	const groups = new Map<string, LibraryItem[]>();
	for (const item of items) {
		if (!item.hash || item.status !== 'finished') continue;
		const key = hashKeyOf(item);
		groups.set(key, [...(groups.get(key) ?? []), item]);
	}
	return [...groups.values()].filter((group) => group.length > 1);
}

export interface BulkResult {
	done: number;
	failed: { label: string; message: string }[];
}

/** Runs `work` over `entries` four at a time, as DMM web's bulk actions do. */
export async function runBulk<T>(
	entries: readonly T[],
	work: (entry: T) => Promise<void>,
	label: (entry: T) => string,
	onProgress?: (finished: number, total: number) => void,
	concurrency = 4
): Promise<BulkResult> {
	const result: BulkResult = { done: 0, failed: [] };
	let next = 0;
	let finished = 0;
	const worker = async () => {
		while (next < entries.length) {
			const entry = entries[next++];
			try {
				await work(entry);
				result.done++;
			} catch (error) {
				result.failed.push({ label: label(entry), message: error instanceof Error ? error.message : 'The provider request failed.' });
			}
			onProgress?.(++finished, entries.length);
		}
	};
	await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker));
	return result;
}

export const formatBytes = (bytes: number): string => {
	if (!Number.isFinite(bytes) || bytes <= 0) return 'Unknown size';
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
	return `${(bytes / 1024 ** exponent).toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
};

export const formatAgo = (since: number, now = Date.now()): string => {
	const seconds = Math.max(0, Math.round((now - since) / 1000));
	if (seconds < 60) return 'just now';
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
};

export const filePath = (name: string, path?: string): string =>
	path ? `${path.replace(/^\/+|\/+$/g, '')}/${name}` : name;

/** The provider an add goes to: the saved or picked one while it is connected, else the first connected one. */
export const addProviderFor = (wanted: string | null | undefined, connected: readonly ProviderId[]): ProviderId | null =>
	wanted && connected.includes(wanted as ProviderId) ? (wanted as ProviderId) : connected[0] ?? null;
