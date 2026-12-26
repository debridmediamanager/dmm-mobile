import { bestMatchScores, byBestMatch } from './web/utils/bestMatch';
import { filterReleases, type UsenetRelease } from './web/utils/usenetMerge';

/** What the Usenet tab shows and decides, apart from drawing it. */

/** Biggest first, or the ones fitting the saved best match before the rest. */
export function orderReleases(rows: readonly UsenetRelease[], bestMatch: string): UsenetRelease[] {
	const bySize = [...rows].sort((a, b) => b.size - a.size);
	return bestMatch ? byBestMatch(bySize, bestMatchScores(bestMatch, bySize, filterReleases)) : bySize;
}
