import { bestMatchScores, byBestMatch } from './web/utils/bestMatch';
import { chosenRelease, countedReleaseOptions, withRelease, type ReleaseOption, type ReleaseTermKind } from './web/utils/releaseTokens';
import { hasResolutionToken, RESOLUTIONS, toggleResolutionToken } from './web/utils/resolutionTokens';
import { matchesTvEpisodeFilter, type TvEpisodeFilter, type TvEpisodeMatch } from './web/utils/tvEpisodes';
import { filterReleases, type UsenetRelease } from './web/utils/usenetMerge';
import type { UsenetResult } from './webStubs/services/nzb2rd';

/** What the Usenet tab shows and decides, apart from drawing it. */

/** Biggest first, or the ones fitting the saved best match before the rest. */
export function orderReleases(rows: readonly UsenetRelease[], bestMatch: string): UsenetRelease[] {
	const bySize = [...rows].sort((a, b) => b.size - a.size);
	return bestMatch ? byBestMatch(bySize, bestMatchScores(bestMatch, bySize, filterReleases)) : bySize;
}

type RowsFor = (query: string) => UsenetRelease[];

/**
 * DMM web's SearchTokens: the title's words, then the film's year or the season, each with the filter term that finds it.
 * Any one character may stand for a symbol, or none: web's `spider-?man` and `amé?lie` miss Spider.Man and Amelie.
 */
export function titleTerms(title: string, season: number | undefined, year = ''): { label: string; term: string }[] {
	const last = season === undefined ? year : `s${String(season).padStart(2, '0')}`;
	// A leading dash would leave out what the word names, and a lone one names nothing.
	const words = title.toLowerCase().replace(/:/g, '').split(/\s+/).map((word) => word.replace(/^-+/, '')).filter((word) => /[\p{L}\p{N}]/u.test(word));
	return [...new Set([...words, last])].filter(Boolean).map((label) => ({ label, term: /[a-z0-9]/.test(label) ? label.replace(/[^a-z0-9]/g, '.?') : label }));
}
export const hasTerm = (query: string, term: string): boolean => query.split(/\s+/).includes(term);
export const toggleTerm = (query: string, term: string): string => {
	const terms = query.split(/\s+/).filter(Boolean);
	return (terms.includes(term) ? terms.filter((each) => each !== term) : [...terms, term]).join(' ');
};

/** The resolutions some listed release has, or the one asked for, with how many it leaves. */
export const resolutionChips = (query: string, rowsFor: RowsFor): { resolution: string; active: boolean; count: number }[] =>
	RESOLUTIONS.map((resolution) => {
		const active = hasResolutionToken(query, resolution);
		return { resolution, active, count: rowsFor(active ? query : toggleResolutionToken(query, resolution)).length };
	}).filter(({ active, count }) => active || count > 0);

const SELECTS: [ReleaseTermKind, string][] = [['size', 'Size'], ['quality', 'Quality'], ['codec', 'Codec'], ['hdr', 'HDR']];

/** Size, quality, codec and HDR, each with what choosing it leaves; one that would leave nothing is not offered. */
export const releaseSelects = (query: string, rowsFor: RowsFor): { kind: ReleaseTermKind; label: string; chosen: string; options: (ReleaseOption & { count: number })[] }[] =>
	SELECTS.map(([kind, label]) => ({ kind, label, chosen: chosenRelease(query, kind), options: countedReleaseOptions(kind, rowsFor(withRelease(query, kind, '')), (row) => row.size) })).filter(({ chosen, options }) => chosen || options.length);

type EpisodeReader = (title: string) => TvEpisodeMatch;

/** Marks the postings the Packs chip counts: the indexers flag only those their own pack search found. */
export const markPacks = (postings: readonly UsenetResult[], read: EpisodeReader | null): UsenetResult[] =>
	postings.map((posting) => (read ? { ...posting, isPack: read(posting.title).kind === 'pack' } : posting));

/** The releases behind an episode chip; all of them with none picked. */
export const releasesOf = (rows: UsenetRelease[], part: TvEpisodeFilter | null, read: EpisodeReader | null): UsenetRelease[] =>
	part === null || !read ? rows : rows.filter((row) => matchesTvEpisodeFilter(read(row.title), part));
