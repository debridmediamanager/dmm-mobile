import { pause } from './addRuns';
import type { LibraryItem, ProviderId, ProviderTokens } from './model';
import { cachedOnOffcloud, cachedOnPremiumize, cachedOnTorBox } from './releaseProviders';
import { availableOn, type CachedProvider } from './releaseView';
import { episodeOf } from './titles';
import type { SearchResult } from './web/services/mediasearch';
import { isCyrillicLed } from './web/utils/cyrillicLed';
import type { UserTorrent } from './web/torrent/userTorrent';
import { isVideo } from './web/utils/selectable';
import { isRdBlockedName } from './web/utils/deInfringe';
import { filenameParse } from './web/utils/filenameParse';
import { airedEpisodeCount, getSeasonCoverage, planSeason, preferSharedPacks, summarisePlan, type SeasonCandidate, type SeasonPlanEntry } from './web/utils/seasonPacks';

/** DMM web's "add every season": what the library lacks of a show, as cached packs, or episode by episode where no pack is cached. */
interface Candidate extends SeasonCandidate {
	rdAvailable?: boolean;
	adAvailable?: boolean;
	dlAvailable?: boolean;
	files?: { filename: string }[];
	episodes?: number[];
}
interface SeasonAnswer {
	season: number;
	packs: Candidate[];
	episodes: Record<string, Candidate[]>;
}
export interface ShowSeasons {
	imdbId: string;
	title: string;
	episodeCounts: Record<number, number>;
	lastEpisodeToAir?: { season_number: number; episode_number: number } | null;
}
export interface SeasonPlan {
	provider: CachedProvider;
	entries: SeasonPlanEntry[];
	summary: ReturnType<typeof summarisePlan>;
}
export type AskSeasons = (seasons: number[], mode: 'packs' | 'episodes') => Promise<SeasonAnswer[]>;
/** Cached hashes, with how many videos each holds where the service says. */
export type AskCached = (provider: 'tb' | 'pm' | 'oc', key: string, hashes: string[]) => Promise<Map<string, number | undefined>>;

const lower = (hash: string) => hash.toLowerCase();
const askCached: AskCached = async (provider, key, hashes) => {
	if (provider === 'tb') {
		const found = Object.entries(await cachedOnTorBox(key, hashes)) as [string, { files?: { name?: string }[] } | null][];
		return new Map(found.map(([hash, entry]) => [lower(hash), entry?.files?.filter((file) => isVideo({ path: file.name ?? '' })).length]));
	}
	const hits: { hash: string; cached: boolean }[] = await (provider === 'pm' ? cachedOnPremiumize : cachedOnOffcloud)(key, hashes);
	return new Map(hits.filter((hit) => hit.cached).map((hit) => [lower(hit.hash), undefined]));
};
const mapCandidates = (answers: SeasonAnswer[], apply: (candidate: Candidate) => Candidate | null): SeasonAnswer[] => {
	const all = (list: Candidate[]) => list.flatMap((candidate) => apply(candidate) ?? []);
	return answers.map(({ season, packs, episodes }) => ({ season, packs: all(packs), episodes: Object.fromEntries(Object.entries(episodes ?? {}).map(([episode, list]) => [episode, all(list)])) }));
};

/** Real-Debrid, AllDebrid and Debrid-Link are answered by DMM; the others by the service itself. */
async function servable(answers: SeasonAnswer[], provider: ProviderId, keys: ProviderTokens, ask: AskCached): Promise<SeasonAnswer[]> {
	if (provider === 'rd') return mapCandidates(answers, (row) => (row.rdAvailable ? row : null));
	if (provider === 'ad') return mapCandidates(answers, (row) => (row.adAvailable ? row : null));
	if (provider === 'dl') return mapCandidates(answers, (row) => (row.dlAvailable ? row : null));
	const key = keys[provider];
	if (!key) return [];
	const hashes = new Set(answers.flatMap(({ packs, episodes }) => [...packs, ...Object.values(episodes ?? {}).flat()].map((row) => row.hash)));
	const cached = await ask(provider as 'tb' | 'pm' | 'oc', key, [...hashes]);
	return mapCandidates(answers, (row) => (cached.has(lower(row.hash)) ? { ...row, videoCount: cached.get(lower(row.hash)) ?? row.videoCount } : null));
}

export async function planSeasons(show: ShowSeasons, provider: CachedProvider, items: readonly LibraryItem[], keys: ProviderTokens, seasonsOf: AskSeasons, ask: AskCached = askCached): Promise<SeasonPlan> {
	const seasons = Object.keys(show.episodeCounts).map(Number).filter((season) => season > 0).sort((a, b) => a - b);
	const aired = Object.fromEntries(seasons.map((season) => [season, airedEpisodeCount(season, show.episodeCounts[season], show.lastEpisodeToAir)]));
	const library = items.filter((item) => item.provider === provider).map((item) => ({ id: `${provider}:${item.id}`, hash: item.hash, info: filenameParse(item.filename || item.title, true) }) as unknown as UserTorrent);
	const entriesOf = (answers: SeasonAnswer[]) =>
		answers.map((answer) => {
			const rows = [...answer.packs, ...Object.values(answer.episodes).flat()];
			return planSeason({
				season: answer.season,
				expectedEpisodeCount: aired[answer.season] ?? 0,
				episodeCounts: aired,
				coverage: getSeasonCoverage(library, { season: answer.season, showTitle: show.title, servicePrefix: provider, knownHashes: new Set(rows.map((row) => lower(row.hash))) }),
				// Real-Debrid refuses these names every time; every other service serves them.
				packCandidates: provider === 'rd' ? answer.packs.filter((row) => !isRdBlockedName(row.title, (row.files ?? []).map((file) => file.filename))) : answer.packs,
				episodeCandidates: new Map(Object.entries(answer.episodes).filter(([, list]) => list.length).map(([episode, list]) => [Number(episode), list])),
			});
		});
	let entries = entriesOf(await servable(await seasonsOf(seasons, 'packs'), provider, keys, ask));
	const lacking = entries.filter((entry) => entry.status === 'gap' && entry.missingEpisodes.length).map((entry) => entry.season);
	if (lacking.length) {
		const again = new Map(entriesOf(await servable(await seasonsOf(lacking, 'episodes'), provider, keys, ask)).map((entry) => [entry.season, entry]));
		entries = entries.map((entry) => again.get(entry.season) ?? entry);
	}
	entries = preferSharedPacks(entries.sort((a, b) => a.season - b.season));
	return { provider, entries, summary: summarisePlan(entries) };
}

/** How many episodes of the season a pack's own file names leave out, and how many of its videos nobody can place. */
type Files = { videoCount?: number; files?: { filename: string; marker?: unknown }[] };
function gaps(row: Files, season: number, expected: number): { missing: number; unplaced: number } {
	const placed = (row.files ?? []).filter((file) => !file.marker && isVideo({ path: file.filename })).flatMap((file) => episodeOf(file.filename, season) ?? []);
	const has = new Set(placed.flatMap((at) => (at.season === season ? Array.from({ length: (at.end ?? at.episode) - at.episode + 1 }, (_, n) => at.episode + n) : [])));
	return { missing: Array.from({ length: expected }, (_, n) => n + 1).filter((episode) => !has.has(episode)).length, unplaced: (row.videoCount ?? 0) - placed.length };
}
/** More episodes missing than the files nobody can place could be. A pack with no readable name at all says nothing. */
const lacksEpisodes = (row: Files, season: number, expected: number): boolean => {
	const { missing, unplaced } = gaps(row, season, expected);
	return unplaced < (row.videoCount ?? 0) && missing > unplaced;
};
const coversSeason = (row: Files, season: number, expected: number): boolean => gaps(row, season, expected).missing === 0;

/**
 * DMM web's "Whole season" and "Every episode": the same run over the releases listed on the season's page. Null when
 * the list has nothing for it. A name led by Cyrillic is a dub nobody picked, so it is passed over.
 */
export function listedSeason(rows: readonly SearchResult[], provider: CachedProvider, whole: boolean, season: number, expected: number, held: ReadonlySet<string>): SeasonPlan | null {
	const cached = rows.filter((row) => availableOn(row, provider) && !isCyrillicLed(row.title));
	const all = cached.filter((row) => row.videoCount >= Math.max(1, expected - 2) && row.videoCount <= expected + 2 && row.videoCount > 1 && !lacksEpisodes(row, season, expected));
	// Too few videos, and names that do not show them to hold every episode: only where nothing better is listed.
	const doubtful = (row: SearchResult) => row.videoCount < expected && !coversSeason(row, season, expected);
	const packs = [...all.filter((row) => !doubtful(row)), ...all.filter(doubtful)];
	const there = packs.find((row) => held.has(lower(row.hash)));
	const episodes = new Map<number, SearchResult[]>();
	for (const row of whole ? [] : cached.filter(({ videoCount }) => videoCount === 1)) {
		const at = episodeOf(row.title, season) ?? episodeOf(row.files[0]?.filename ?? '', season);
		if (at?.season === season && !at.end) episodes.set(at.episode, [...(episodes.get(at.episode) ?? []), row]);
	}
	// An episode the library already has from this list needs no second copy.
	for (const [episode, list] of episodes) if (list.some((row) => held.has(lower(row.hash)))) episodes.delete(episode);
	if (whole ? !packs.length || (there && (!doubtful(there) || doubtful(packs[0]))) : !episodes.size) return null;
	const entry = { season, status: whole ? 'pack' : 'episodes', expectedEpisodeCount: expected, missingEpisodes: whole ? [] : [...episodes.keys()], packCandidates: whole ? packs.filter((row) => !held.has(lower(row.hash))) : [], episodeCandidates: episodes, addCount: whole ? 1 : episodes.size } as unknown as SeasonPlanEntry;
	return { provider, entries: [entry], summary: summarisePlan([entry]) };
}

const range = (seasons: number[]) => seasons.map((season) => `S${String(season).padStart(2, '0')}`).join(', ');
/** What the run would do, for the person to agree to first. */
export function describePlan({ summary }: SeasonPlan): string {
	return [
		summary.packs.length ? `Whole seasons: ${range(summary.packs.map((entry) => entry.season))}.` : '',
		summary.upgrades.length ? `You have ${range(summary.upgrades.map((entry) => entry.season))} as single episodes; they stay.` : '',
		summary.episodeAddCount ? `${summary.episodeAddCount} single episodes of ${range(summary.episodes.map((entry) => entry.season))}.` : '',
		summary.held.length ? `Already there: ${range(summary.held.map((entry) => entry.season))}.` : '',
		summary.gaps.length ? `Nothing cached for ${range(summary.gaps.map((entry) => entry.season))}.` : '',
	].filter(Boolean).join('\n');
}

/** 'paused' is the provider refusing every add for a while, or not answering; 'uncached' is this release alone, taken out again by `add`. */
export type AddOutcome = 'added' | 'uncached' | 'paused';
export type AddCached = (hash: string) => Promise<AddOutcome>;
export interface SeasonRun {
	added: number;
	/** Seasons that did not come whole. */
	missing: number[];
	/** It refused for longer than Real-Debrid was ever seen to pause. */
	refused: boolean;
}

/** How long DMM web waits before it tries a paused add again, and how many refusals are more than a pause. */
const PAUSE_MS = 30_000;
const GIVE_UP_AFTER = 5;

/** Asks again after a pause. 'paused' is then a refusal longer than any pause seen, or a stop. */
export async function waitOut(add: () => Promise<AddOutcome>, signal: AbortSignal, wait: (ms: number) => Promise<void> = (ms) => pause(ms, signal)): Promise<AddOutcome> {
	for (let refusals = 1; !signal.aborted; refusals++) {
		const outcome = await add();
		if (outcome !== 'paused' || refusals === GIVE_UP_AFTER) return outcome;
		await wait(PAUSE_MS);
	}
	return 'paused';
}

/** One add at a time, spaced by `add` itself; the next candidate when one is not cached; a pack that covers several seasons is added once. */
export async function runSeasonPlan(plan: SeasonPlan, add: AddCached, onSeason: (season: number) => void, signal: AbortSignal, wait: (ms: number) => Promise<void> = (ms) => pause(ms, signal)): Promise<SeasonRun> {
	const done = new Set<string>();
	const run: SeasonRun = { added: 0, missing: plan.summary.gaps.map((entry) => entry.season), refused: false };
	const over = () => signal.aborted || run.refused;
	const first = async (candidates: SeasonCandidate[]): Promise<Candidate | null> => {
		for (const candidate of candidates) {
			if (done.has(lower(candidate.hash))) return candidate;
			if (over()) return null;
			const outcome = await waitOut(() => add(candidate.hash), signal, wait);
			run.refused = outcome === 'paused' && !signal.aborted;
			if (outcome !== 'added') continue;
			done.add(lower(candidate.hash));
			run.added++;
			return candidate;
		}
		return null;
	};
	/** By the names of its files, or by their number where the names say nothing. */
	const isWhole = (pack: Candidate, { season, expectedEpisodeCount }: SeasonPlanEntry): boolean => {
		const promised = pack.seasons?.length ? plan.entries.filter((entry) => pack.seasons!.includes(entry.season)).reduce((sum, entry) => sum + entry.expectedEpisodeCount, 0) : 0;
		return coversSeason(pack, season, expectedEpisodeCount) || ((pack.videoCount ?? 0) >= Math.max(expectedEpisodeCount, promised) && !lacksEpisodes(pack, season, expectedEpisodeCount));
	};
	for (const entry of plan.entries) {
		if (entry.status === 'held' || entry.status === 'gap') continue;
		if (over()) {
			run.missing.push(entry.season);
			continue;
		}
		onSeason(entry.season);
		if (entry.status === 'pack') {
			const got = await first(entry.packCandidates);
			if (!got || !isWhole(got, entry)) run.missing.push(entry.season);
			continue;
		}
		const covered = new Set<number>();
		for (const [episode, candidates] of [...entry.episodeCandidates].sort(([a], [b]) => a - b)) {
			if (covered.has(episode)) continue;
			const got = await first(candidates);
			for (const each of got ? (got.episodes ?? [episode]) : []) covered.add(each);
		}
		if (entry.missingEpisodes.some((episode) => !covered.has(episode))) run.missing.push(entry.season);
	}
	run.missing.sort((a, b) => a - b);
	return run;
}
