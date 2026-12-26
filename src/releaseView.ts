import type { LibraryFile, LibraryItem, ProviderId } from './model';
import type { ReleasePart, ReleaseTarget } from './releaseSearch';
import { episodeOf, mainFile } from './titles';
import type { FileData, SearchResult } from './web/services/mediasearch';
import type { AnimeEpisodeSummary } from './web/utils/animeEpisodes';
import { bestMatchScores, byBestMatch, torrentGroup } from './web/utils/bestMatch';
import { episodeSize, packEpisodes, sortByBiggest, sortByMedian, totalFileSize } from './web/utils/results';
import { isRdBlockedFilename } from './web/utils/rdFilenameFilter';
import { isVideo } from './web/utils/selectable';
import { summarizeTvEpisodes, type TvEpisodeMatch } from './web/utils/tvEpisodes';

/** What the release page shows and decides, apart from drawing it. */

/** Services that say what they hold ready. put.io does not: it takes a release and fetches it. */
export type CachedProvider = Exclude<ProviderId, 'pt'>;
export const hasCache = (provider: ProviderId): provider is CachedProvider => provider !== 'pt';

/** Cached services in DMM web's order of preference for playing (its watchService.ts). */
export const PLAY_ORDER: readonly ProviderId[] = ['rd', 'ad', 'tb', 'pm', 'oc', 'dl'];
export const availableOn = (row: SearchResult, provider: ProviderId): boolean => provider !== 'pt' && Boolean(row[`${provider}Available`]);
/** An archive with no video in it plays nowhere, cached or not. */
export const playsOn = (row: SearchResult, connected: Record<ProviderId, boolean>): ProviderId | null => PLAY_ORDER.find((provider) => connected[provider] && availableOn(row, provider) && !row.archiveOnly?.[provider as 'rd']) ?? null;

/** DMM web's order for the page: cached first, then by the size of what plays; the preferred ones first when asked. */
export function sorter(target: ReleaseTarget, bestMatch: string, keep: (term: string, rows: SearchResult[]) => SearchResult[], animeEpisodes = 0): (rows: SearchResult[]) => SearchResult[] {
	return (rows) => {
		const sorted = target.kind === 'movie' ? sortByBiggest([...rows]) : sortByMedian([...rows], target.kind === 'season' ? (row) => packEpisodes(row, target.episodeCounts, target.season) : animeEpisodes);
		return bestMatch ? byBestMatch(sorted, bestMatchScores(bestMatch, sorted, keep), torrentGroup) : sorted;
	};
}

/** A name Real-Debrid refuses is hidden when asked, unless a TorBox or AllDebrid copy can still bring it there. */
export const shownDespiteRd = (row: SearchResult, connected: Record<ProviderId, boolean>): boolean =>
	!isRdBlockedFilename(row.title) || (connected.rd && !row.rdAvailable && ((connected.tb && row.tbAvailable) || (connected.ad && row.adAvailable) || Boolean(row.tbTransferred)));

const gb = (mb: number): string => (mb >= 1024 ? `${(mb / 1024).toFixed(mb >= 102_400 ? 0 : 1)} GB` : `${Math.round(mb)} MB`);

/** "24.1 GB · 10 videos, 2.4 GB each" */
export function sizeLine(row: SearchResult, target: ReleaseTarget, animeEpisodes = 0): string {
	const total = totalFileSize(row);
	const parts = [total > 0 ? gb(total) : 'Size unknown'];
	// Only a provider's listing says how many videos there are.
	if (row.videoCount > 1 && row.files.length > 1) {
		const each = target.kind === 'movie' ? row.biggestFileSize : episodeSize(row, target.kind === 'season' ? packEpisodes(row, target.episodeCounts, target.season) : animeEpisodes);
		parts.push(`${row.videoCount} videos${each > 0 ? `, ${gb(each)} ${target.kind === 'movie' ? 'biggest' : 'each'}` : ''}`);
	}
	return parts.join(' · ');
}

export interface PartChip {
	part: ReleasePart;
	label: string;
	count?: number;
	/** Nothing in it: shown, so a season reads whole, but not pickable. */
	empty?: boolean;
	unaired?: boolean;
}

export function seasonChips(titles: Iterable<string>, read: (title: string) => TvEpisodeMatch, expected: number, firstUnaired: number | null): PartChip[] {
	const { episodes, packs, other } = summarizeTvEpisodes(titles, read);
	const last = Math.max(expected, ...episodes.keys(), 0);
	return [
		{ part: null, label: 'All' },
		{ part: 'packs', label: 'Packs', count: packs, empty: packs === 0 },
		...Array.from({ length: last }, (_, n) => {
			const count = episodes.get(n + 1) ?? 0;
			return { part: n + 1, label: `E${String(n + 1).padStart(2, '0')}`, count, empty: count === 0, unaired: firstUnaired !== null && n + 1 >= firstUnaired };
		}),
		...(other ? [{ part: 'other' as const, label: 'Other', count: other }] : []),
	];
}

export const animeChips = (summary: AnimeEpisodeSummary): PartChip[] => [
	{ part: null, label: 'All' },
	...(summary.batches ? [{ part: 'batch' as const, label: 'Packs', count: summary.batches }] : []),
	...summary.episodes.map(({ episode, count }) => ({ part: episode, label: `E${String(episode).padStart(2, '0')}`, count })),
	...(summary.unnumbered ? [{ part: 'unnumbered' as const, label: 'Other', count: summary.unnumbered }] : []),
];

const base = (path: string) => path.split('/').pop()!.toLowerCase();
export const videosOf = (row: SearchResult): FileData[] => row.files.filter((file) => !file.marker && isVideo({ path: file.filename }));

/**
 * The file to play once a release is in the library: the one asked for by name, the picked episode's, or its main video.
 * `null` for a pack with no episode picked: which one is the person's to say.
 */
export function fileToPlay(item: LibraryItem, files: LibraryFile[], target: ReleaseTarget, part: ReleasePart, name?: string): LibraryFile | null | undefined {
	if (name) return files.find((file) => base(file.name) === base(name));
	const videos = files.filter((file) => isVideo({ path: file.name }));
	if (videos.length <= 1 || target.kind === 'movie') return mainFile(item, files);
	if (typeof part !== 'number') return null;
	const season = target.kind === 'season' ? target.season : null;
	return videos.find((file) => {
		const found = episodeOf(file.name, season);
		return found && (season === null || found.season === season) && part >= found.episode && part <= (found.end ?? found.episode);
	});
}

/** The library's copies of a release by its hash. */
export function heldByHash(items: readonly LibraryItem[]): Map<string, LibraryItem[]> {
	const held = new Map<string, LibraryItem[]>();
	for (const item of items) if (item.hash) held.set(item.hash.toLowerCase(), [...(held.get(item.hash.toLowerCase()) ?? []), item]);
	// TorBox can file an added magnet under a copy it already held (DMM web's tbHeldElsewhere.ts): one row alone listing a hash no TorBox row owns.
	const listing = new Map<string, LibraryItem[]>();
	for (const item of items) for (const hash of new Set(item.altHashes)) listing.set(hash, [...(listing.get(hash) ?? []), item]);
	for (const [hash, rows] of listing) if (rows.length === 1 && !held.get(hash)?.some((item) => item.provider === 'tb')) held.set(hash, [...(held.get(hash) ?? []), rows[0]]);
	return held;
}

/** What a refused add means. Real-Debrid answers a short pause of the account and a release it never takes alike (DMM web's rdAddPause.ts). */
export const refusedAdd = (provider: ProviderId, label: string, name: string): string =>
	provider !== 'rd' ? `${label} is not taking adds right now. Try again in a few minutes.`
		: isRdBlockedFilename(name) ? 'Real-Debrid refuses this release because of its name. Try another release.'
			: 'Real-Debrid did not take this release. After several adds it pauses for up to 5 minutes, so try again then. If others go through, it is this release: choose another.';
