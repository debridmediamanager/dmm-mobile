import { formatBytes } from './core';
import { copyDetails, type DetailSection, type FileProbe } from './mediaInfo';
import { PROVIDER_META, type ProviderId } from './model';
import type { ReleaseTarget } from './releaseSearch';
import { availableOn, videosOf } from './releaseView';
import type { CacheCheck, SearchResult } from './web/services/mediasearch';
import { getColorScale, getExpectedEpisodeCount, getQueryForEpisodeCount, withVideosQuery } from './web/utils/episodeUtils';
import { isMovieDigitallyReleased, type MovieReleaseFields } from './web/utils/movieReleaseDates';
import { buildSeasonRegex } from './web/utils/seasonFilter';
import { getStremioDetailUrl } from './web/utils/stremioLinks';
import { buildYearRegex } from './web/utils/yearFilter';
import { titleTerms } from './usenetView';
import { webPrefs } from './webPrefs';
import { dmmFetch } from './webStubs/dmmFetch';

/** What DMM web's release pages offer around their list: ready filters, how old an answer is, who shares a release. */

const words = (query: string) => query.split(/\s+/).filter(Boolean);

/** The filter a page opens with: the saved one, and the year or season where Settings says so. */
export function startingQuery(target: ReleaseTarget, year: number, prefs: Pick<typeof webPrefs, 'get' | 'on'> = webPrefs): string {
	const parts = words(prefs.get('defaultTorrentsFilter'));
	const tolerance = parseInt(prefs.get('movieYearFilter'), 10);
	if (target.kind === 'movie' && year > 0 && tolerance >= 0) parts.push(buildYearRegex(year, tolerance));
	if (target.kind === 'season' && prefs.on('showSeasonFilter')) parts.push(buildSeasonRegex(target.season));
	return parts.join(' ');
}

export interface QueryChip {
	label: string;
	/** What it adds to the filter, or takes out again. */
	query: string;
}

const QUALITY: QueryChip = { label: 'Quality releases', query: 'web.?dl|web.?rip|blu.?ray|remux|dovi|hdr10|2160p' };

/** The title's words and its year or season; for a film that is out digitally, the good sources too. */
export function wordChips(target: ReleaseTarget, facts: { year?: number | string } & Omit<MovieReleaseFields, 'year'>): QueryChip[] {
	const year = target.kind === 'movie' ? String(facts.year || '') : '';
	const chips = titleTerms(target.title, target.kind === 'season' ? target.season : undefined, year).map(({ label, term }) => ({ label, query: term }));
	return target.kind === 'movie' && isMovieDigitallyReleased({ ...facts, year: String(facts.year ?? '') }) ? [QUALITY, ...chips] : chips;
}

/** How many videos a release holds against what the title should have; `query` is the whole filter it would give. */
export function videoChips(target: ReleaseTarget, animeEpisodes: number): QueryChip[] {
	if (target.kind === 'movie') return [{ label: 'Single', query: 'videos:1' }, { label: 'With extras', query: 'videos:>1' }];
	const expected = target.kind === 'season' ? getExpectedEpisodeCount(String(target.season), target.episodeCounts) : animeEpisodes || 13;
	const chips = getColorScale(expected).map(({ label, threshold }) => ({ label, query: getQueryForEpisodeCount(threshold, expected) }));
	return chips.filter((chip, at) => chips.findIndex(({ query }) => query === chip.query) === at);
}
const videoTerms = (query: string) => words(query).filter((word) => word.startsWith('videos:')).join(' ');
export const hasVideos = (query: string, chip: string): boolean => videoTerms(query) === chip;
export const toggleVideos = (query: string, chip: string): string => (hasVideos(query, chip) ? words(query).filter((word) => !word.startsWith('videos:')).join(' ') : withVideosQuery(words(query).join(' '), chip));

/** DMM web takes a cache answer for this long. */
const ANSWER_TTL_MS = 10 * 60 * 1000;
const STATES: Record<CacheCheck['state'], string> = { failed: 'check failed', hit: 'cached', miss: 'not cached', record: "in DMM's records", unknown: 'cache unknown' };

/** What is known of a release on one service, and since when. */
export function evidence(check: CacheCheck | undefined, known: boolean, now: number): string {
	if (!check) return known ? 'reported cached, age unknown' : 'cache unknown';
	const elapsed = Math.max(0, now - check.at);
	const minutes = Math.floor(elapsed / 60_000);
	const age = minutes === 0 ? 'just now' : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
	return `${STATES[check.state]}, ${age}${elapsed >= ANSWER_TTL_MS ? ' (old)' : ''}`;
}
export const archiveOn = (row: SearchResult, provider: ProviderId): boolean => Boolean(row.archiveOnly?.[provider as 'rd']);

/** A line per connected service that has said anything, for the release's sheet. */
export const cacheNotes = (row: SearchResult, providers: readonly ProviderId[], now: number): string =>
	providers.flatMap((provider) => {
		const check = provider === 'pt' ? undefined : row.cacheChecks?.[provider];
		const known = availableOn(row, provider);
		if (!check && !known) return [];
		return [`${PROVIDER_META[provider].label}: ${evidence(check, known, now)}${archiveOn(row, provider) ? ', an archive without a video' : ''}`];
	}).join('\n');

export type Stats = NonNullable<SearchResult['trackerStats']>;
export const toStats = ({ seeders = 0, leechers = 0, downloads = 0 }: Partial<Stats>): Stats => ({ seeders, leechers, downloads, hasActivity: seeders >= 1 && leechers + downloads >= 1 });
/** Who shares it matters only where nothing has it ready. */
export const seedLine = (row: SearchResult): string => (!row.trackerStats || (['rd', 'ad', 'tb', 'pm', 'oc', 'dl'] as const).some((provider) => availableOn(row, provider)) ? '' : row.trackerStats.seeders > 0 ? `${row.trackerStats.seeders} seeding` : 'No seeders');

/** DMM takes one request in two seconds for all of /api/torrents, the search included. */
const STATS_SPACING_MS = 2_200;
const STATS_BATCH = 100;

/** The seeders DMM has on file, 100 releases at a time. Stops at the first refusal: they are a nicety. */
export async function storedStats(hashes: readonly string[], imdbId: string, onAnswer: (stats: Map<string, Stats>, asked: readonly string[]) => void, { signal, post = dmmFetch, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }: { signal: AbortSignal; post?: typeof dmmFetch; wait?: (ms: number) => Promise<void> }): Promise<void> {
	for (let at = 0; at < hashes.length; at += STATS_BATCH) {
		await wait(STATS_SPACING_MS);
		if (signal.aborted) return;
		const batch = hashes.slice(at, at + STATS_BATCH);
		const res = await post('/api/torrents/stats/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hashes: batch, imdbId }), signal }).catch(() => null);
		const body = res?.ok ? ((await res.json().catch(() => null)) as unknown) : null;
		if (signal.aborted || !Array.isArray(body)) return;
		onAnswer(new Map((body as ({ hash: string } & Stats)[]).map((row) => [row.hash.toLowerCase(), toStats(row)])), batch);
	}
}

/** Releases someone already moved to Real-Debrid through DMM, each with the hash it has there: Real-Debrid refuses the release's own. */
export async function transferred(hashes: readonly string[], post: typeof dmmFetch = dmmFetch): Promise<Map<string, string>> {
	const found = new Map<string, string>();
	for (let at = 0; at < hashes.length; at += 200) {
		const res = await post('/api/debrid-uploader/registered', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hashes: hashes.slice(at, at + 200) }) });
		if (!res.ok) break;
		const { transferred: rows = [] } = (await res.json()) as { transferred?: { originalHash: string; rewrittenHash?: string }[] };
		for (const { originalHash, rewrittenHash } of rows) if (rewrittenHash) found.set(originalHash.toLowerCase(), rewrittenHash.toLowerCase());
	}
	return found;
}
/** That copy as a release of its own, for an account it can be added to; null where the release itself is on Real-Debrid. */
export const movedCopy = (row: SearchResult): SearchResult | null => (row.tbTransferredHash && !row.rdAvailable ? { ...row, hash: row.tbTransferredHash, rdAvailable: true, tbTransferred: false, tbTransferredHash: undefined } : null);

/** The seasons a show's page offers, specials (season 0) last, and only where TMDB has some. */
export function seasonNumbers(info: { season_episode_counts?: Record<string, number>; has_specials?: boolean }): number[] {
	const seasons = Object.keys(info.season_episode_counts ?? {}).map(Number).filter((n) => n > 0).sort((a, b) => a - b);
	return info.has_specials ? [...seasons, 0] : seasons;
}
export const seasonName = (season: number): string => (season === 0 ? 'Specials' : `Season ${season}`);

export interface AnimeEntry {
	anidbId: number;
	title: string;
	type: string;
}
/** DMM's /api/anime/by-imdb: the AniDB entries behind a film or show. */
export const animeEntries = (body: unknown, imdbId: string): AnimeEntry[] => (body as { results?: Record<string, AnimeEntry[]> } | null)?.results?.[imdbId] ?? [];
const TYPES: Record<string, string> = { TV: 'TV', OVA: 'OVA', ONA: 'ONA', MOVIE: 'Movie', SPECIAL: 'Special' };
const isWordChar = (char: string | undefined) => !!char && /[\p{L}\p{N}]/u.test(char);
/** The whole words every title starts with: they are said once, by the page's own title. */
function sharedPrefix(titles: readonly string[]): string {
	if (titles.length < 2) return '';
	let length = titles[0].length;
	for (const title of titles) while (!title.startsWith(titles[0].slice(0, length))) length--;
	while (length > 0 && titles.some((title) => isWordChar(title[length]) && isWordChar(title[length - 1]))) length--;
	return titles[0].slice(0, length).replace(/[\s:(\-–—]+$/u, '');
}
/** Short names for an anime's entries, "(2026) · TV" beside "TV". */
export function entryLabels(entries: readonly AnimeEntry[]): { slug: string; title: string; label: string }[] {
	const prefix = sharedPrefix(entries.map(({ title }) => title));
	return entries.map(({ anidbId, title, type }) => ({
		slug: `anidb-${anidbId}`,
		title,
		label: [title.slice(prefix.length).replace(/^[\s:\-–—]+/u, ''), TYPES[type.toUpperCase()]].filter(Boolean).join(' · ') || title,
	}));
}
/** An anime entry's page on AniDB, or on MyAnimeList where DMM files it by that. */
export function animeSite(slug: string): { name: string; url: string } | null {
	const [, source, id] = /^(anidb|mal)-(\d+)$/.exec(slug) ?? [];
	return !id ? null : source === 'mal' ? { name: 'MyAnimeList', url: `https://myanimelist.net/anime/${id}` } : { name: 'AniDB', url: `https://anidb.net/anime/${id}` };
}

/** What is known of a release before adding it: its names, its files, and what ffprobe read of one of them (`probes`: null while DMM is asked, undefined where it gave no answer). */
export function releaseSections(row: SearchResult, size: string, notes: string, probes: readonly FileProbe[] | null | undefined): DetailSection[] {
	const original = row.origin?.row.title;
	const videos = videosOf(row);
	const files = videos.length ? videos : row.files.filter((file) => !file.marker);
	const others = row.files.filter((file) => !file.marker).length - files.length;
	const probe = [...(probes ?? [])].sort((a, b) => b.bytes - a.bytes)[0];
	const name = (path: string) => path.split('/').filter(Boolean).pop() ?? path;
	return [
		{
			title: 'Release',
			rows: [
				{ text: size, note: row.hash },
				...(original && original !== row.title ? [{ text: original, note: 'Original name' }] : []),
				...(row.program ? [{ text: `Contains a program: ${row.program.name}` }] : []),
				...notes.split('\n').filter(Boolean).map((text) => ({ text })),
			],
		},
		{
			title: files.length ? `${videos.length ? 'Videos' : 'Files'} (${files.length})` : 'Files',
			rows: files.length
				? [...files.map((file) => ({ text: name(file.filename), note: file.filesize > 0 ? formatBytes(file.filesize) : undefined })), ...(others > 0 ? [{ text: `and ${others} other ${others === 1 ? 'file' : 'files'}` }] : [])]
				: [{ text: 'No service has listed its files. One does once the release is cached there.' }],
		},
		...(probe ? copyDetails(probe, row.title).map((section) => (section.title === 'File' ? { ...section, title: (probes?.length ?? 0) > 1 ? 'Media info of the largest file' : 'Media info' } : section)) : [{ title: 'Media info', rows: [{ text: probes ? 'DMM has none for this release yet.' : probes === null ? 'Asking DMM…' : 'DMM did not answer. Try again later.' }] }]),
	];
}
/** The IMDb pages an anime entry belongs to, its franchise's first. */
export function imdbPages(slug: string, info: { type?: string; imdbid?: string }, franchise: { entries: readonly AnimeEntry[]; imdbIds: readonly string[] }): { kind: 'movie' | 'tv'; imdbId: string }[] {
	const type = info.type || franchise.entries.find(({ anidbId }) => slug === `anidb-${anidbId}`)?.type || '';
	const own = /^tt\d+$/.test(info.imdbid ?? '') ? [info.imdbid!] : [];
	return (franchise.imdbIds.length ? franchise.imdbIds : own).map((imdbId) => ({ kind: type.toUpperCase() === 'MOVIE' ? 'movie' : 'tv', imdbId }));
}

/** The first listed release a service has ready to play; null where the library holds it already. */
export function bestToAdd(listed: readonly SearchResult[], provider: ProviderId, held: (row: SearchResult) => boolean): SearchResult | null {
	const best = listed.find((row) => availableOn(row, provider) && !archiveOn(row, provider));
	return best && !held(best) ? best : null;
}

/** The title's own page in Stremio, at the picked episode or the first; an anime entry has none. */
export const stremioPage = (target: ReleaseTarget, part: unknown): string | null =>
	!target.imdbId || target.kind === 'anime' ? null : target.kind === 'movie' ? getStremioDetailUrl(target.imdbId) : getStremioDetailUrl(target.imdbId, { season: target.season, episode: typeof part === 'number' ? part : 1 });
