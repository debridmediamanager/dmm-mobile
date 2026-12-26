import type { ProviderId, ProviderTokens } from './model';
import { askSource, enabledSources, type ExternalSource, type FetchJson } from './releaseSources';
import { searchToken, SearchUnavailable } from './searchToken';
import { DMM_ORIGIN } from './tvLink';
import { hasSubstantialTitle, type SearchResult } from './web/services/mediasearch';
import { mergeSearchResults } from './web/utils/mergeSearchResults';
import { checkSearchBatch } from './web/utils/searchAvailability';
import { DMM_SOURCE, initSourceStates, markSourceResults, markSourceStatus, type SearchSourceStates } from './web/utils/searchSources';
import { searchStateFromStatusHeader } from './web/utils/searchNotice';
import { seasonPagingParams } from './web/utils/seasonPaging';
import type { AnimeEpisodeFilter, AnimeEpisodeSummary } from './web/utils/animeEpisodes';
import type { TvEpisodeFilter } from './web/utils/tvEpisodes';
import { webPrefs } from './webPrefs';

/**
 * DMM web's release search for one page: DMM's own releases page by page, the enabled addons beside the first page,
 * then what each connected provider holds. The rules are DMM web's own modules (src/web); this is the pages' fetchData.
 */
export type ReleaseTarget =
	| { kind: 'movie'; imdbId: string; title: string }
	| { kind: 'season'; imdbId: string; title: string; season: number; episodeCounts: Record<number, number>; seasonCount: number; anime: boolean }
	/** An AniDB (or MAL) entry: `slug` as DMM files it. */
	| { kind: 'anime'; slug: string; imdbId: string; title: string };

/** The part of a title a page reads: a season's episode, packs or the rest; an anime entry's episode. */
export type ReleasePart = TvEpisodeFilter | AnimeEpisodeFilter | null;

export interface ReleaseState {
	rows: SearchResult[];
	sources: SearchSourceStates;
	/** `processing`: DMM is scraping the title right now. */
	status: 'loading' | 'loaded' | 'processing';
	/** Every source and every availability check has answered. */
	settled: boolean;
	hasMore: boolean;
	error: string;
	animeEpisodes?: AnimeEpisodeSummary;
}

/** An addon that fails or crawls this often is left alone for the rest of the season. */
const MAX_STRIKES = 3;
const SLOW_MS = 5000;
const ANIME_PAGE = 50;

export interface ReleaseDeps {
	keys(): Promise<ProviderTokens>;
	sponsor(): Promise<string | null>;
	fetcher?: FetchJson;
	sources?: () => ExternalSource[];
	check?: typeof checkSearchBatch;
	/** Which of these someone has moved to Real-Debrid already, by the hash they have there. */
	transferred?: (hashes: readonly string[]) => Promise<ReadonlyMap<string, string>>;
	/** A season's addons are asked two episodes at a time, this far apart. */
	pause?: number;
}

export class ReleaseSearch {
	state: ReleaseState = { rows: [], sources: {}, status: 'loading', settled: false, hasMore: false, error: '' };
	/** The page's order: DMM web's size sort with the best match first. Run on new rows, and on all of them once settled. */
	sort: (rows: SearchResult[]) => SearchResult[] = (rows) => rows;
	private run = 0;
	private readonly listeners = new Set<() => void>();
	/** The last page read of each part, and whether there is more: a part already read is not read again. */
	private readonly reads = new Map<string, { page: number; hasMore: boolean }>();
	private readonly fetcher: FetchJson;

	constructor(readonly target: ReleaseTarget, private readonly deps: ReleaseDeps) {
		this.fetcher = deps.fetcher ?? ((url, init) => (fetch as unknown as FetchJson)(url, init));
	}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};
	getState = (): ReleaseState => this.state;
	private set(change: Partial<ReleaseState>): void {
		this.state = { ...this.state, ...change };
		this.listeners.forEach((listener) => listener());
	}

	/** Applies one of the shared checks' updates, on copies: they write to the rows they are given. */
	update = (change: SearchResult[] | ((rows: SearchResult[]) => SearchResult[])): void => {
		this.set({ rows: typeof change === 'function' ? change(this.state.rows.map((row) => ({ ...row }))) : change });
	};
	/** Says nothing when the order stands: the page sorts again on what it reads off the rows, and a new list would set that off for ever. */
	resort(): void {
		const rows = this.sort([...this.state.rows]);
		if (rows.some((row, at) => row !== this.state.rows[at])) this.set({ rows });
	}
	/** A service was asked about one release and answered: the row says so, in its new place. */
	mark(hash: string, provider: ProviderId, cached: boolean): void {
		const checked = (row: SearchResult): SearchResult => ({
			...row,
			[`${provider}Available`]: cached,
			cacheChecks: { ...row.cacheChecks, [provider]: { state: cached ? 'hit' : 'miss', at: Date.now() } },
		});
		this.set({ rows: this.sort(this.state.rows.map((row) => (row.hash === hash ? checked(row) : row))) });
	}
	/** Something learned of some rows that moves none of them. The others stay as they are, so their rows are not drawn again. */
	note(about: ReadonlyMap<string, Partial<SearchResult>>): void {
		if (about.size) this.set({ rows: this.state.rows.map((row) => (about.has(row.hash.toLowerCase()) ? { ...row, ...about.get(row.hash.toLowerCase()) } : row)) });
	}
	/** The page is gone: answers still under way change nothing. */
	stop(): void {
		this.run++;
	}

	start(part: ReleasePart = null): Promise<void> {
		this.run++;
		this.reads.clear();
		this.set({ rows: [], error: '', animeEpisodes: undefined });
		return this.read(part, 0, true);
	}

	/** A chip was picked: read its first page unless it has been, for those DMM pages by chip (sponsors, anime). */
	async pick(part: ReleasePart): Promise<void> {
		if (this.target.kind === 'movie') return;
		if (this.target.kind === 'season' && !(await this.deps.sponsor())) return;
		const read = this.reads.get(String(part));
		if (read) return this.set({ hasMore: read.hasMore });
		return this.read(part, 0, false);
	}

	async more(part: ReleasePart = null): Promise<void> {
		if (this.state.status === 'loading') return;
		const byPart = this.target.kind === 'anime' || (this.target.kind === 'season' && Boolean(await this.deps.sponsor()));
		const key = byPart ? part : null;
		return this.read(key, (this.reads.get(String(key))?.page ?? -1) + 1, false);
	}

	private async request(part: ReleasePart, page: number): Promise<{ rows: SearchResult[]; notice: 'loaded' | 'processing'; hasMore: boolean; episodes?: AnimeEpisodeSummary }> {
		const { target } = this;
		for (let attempt = 0; ; attempt++) {
			const [dmmProblemKey, solution] = await searchToken.get();
			// Read for every try: it may have been taken out during a wait.
			const sponsor = target.kind === 'season' ? await this.deps.sponsor() : null;
			const query = new URLSearchParams({ dmmProblemKey, solution, page: String(page) });
			if (target.kind === 'anime') {
				query.set('animeId', target.slug);
				if (part !== null) query.set('episode', String(part));
			} else {
				query.set('imdbId', target.imdbId);
				query.set('onlyTrusted', webPrefs.get('onlyTrustedTorrents'));
				query.set('maxSize', webPrefs.get(target.kind === 'movie' ? 'movieMaxSize' : 'episodeMaxSize'));
				if (target.kind === 'season') query.set('seasonNum', String(target.season));
			}
			const paging = target.kind === 'season' && sponsor ? `&${seasonPagingParams(target.episodeCounts, target.seasonCount, target.anime, part as TvEpisodeFilter | null)}` : '';
			const path = { movie: 'movie', season: 'tv', anime: 'anime' }[target.kind];
			const res = await this.fetcher(`${DMM_ORIGIN}/api/torrents/${path}?${query}${paging}`, { headers: sponsor ? { 'x-dmm-sponsor': sponsor } : {} });
			// A token DMM no longer takes (its key was rotated): one more try with a new one.
			if (res.status === 403 && attempt === 0) {
				searchToken.forget();
				continue;
			}
			if (res.status === 429 && attempt < 3) {
				await new Promise((resolve) => setTimeout(resolve, Math.min(Number(res.headers.get('retry-after')) || 2, 30) * 1000));
				continue;
			}
			// 204: nobody has scraped the title yet.
			if (res.status === 204) return { rows: [], notice: searchStateFromStatusHeader(res.headers.get('status')), hasMore: false };
			if (!res.ok) throw new Error(`DMM answered ${res.status} for this search.`);
			const body = (await res.json()) as { results?: SearchResult[]; episodes?: AnimeEpisodeSummary };
			const rows = (body.results ?? []).map((row) => ({ ...row, rdAvailable: false, adAvailable: false, tbAvailable: false, pmAvailable: false, ocAvailable: false, dlAvailable: false, noVideos: false, files: row.files ?? [] }));
			return { rows, notice: 'loaded', hasMore: target.kind === 'anime' ? rows.length >= ANIME_PAGE : rows.length > 0, episodes: body.episodes };
		}
	}

	private async read(part: ReleasePart, page: number, first: boolean): Promise<void> {
		const run = this.run;
		const current = () => this.run === run;
		const key = String(part);
		// Booked before the answer: a failed read counts as read, or picking the chip again would repeat it on every failure.
		this.reads.set(key, { page, hasMore: true });
		const addons = first && this.target.kind !== 'anime' ? (this.deps.sources ?? enabledSources)() : [];
		this.set({ status: 'loading', settled: false, error: '', sources: initSourceStates(addons) });
		const keys = await this.deps.keys().catch(() => ({}) as ProviderTokens);
		if (!current()) return;

		const checks: Promise<unknown>[] = [];
		const listed: string[] = [];
		const take = (answer: SearchResult[], source: string) => {
			if (!current()) return;
			const yearFirst = /^\d{4}\b/.test(this.target.title);
			const usable = answer.filter((row) => hasSubstantialTitle(row.title) && (yearFirst || this.target.kind === 'anime' || !/^\d{4}\)/.test(row.title)));
			const { rows, added } = mergeSearchResults(this.state.rows, usable, source);
			// Rows on screen keep their place while the search runs; the whole list is sorted once everything is in.
			this.set({ rows: added.length ? [...rows, ...this.sort(added)] : rows, sources: markSourceResults(this.state.sources, source, added.length) });
			if (!added.length) return;
			listed.push(...added.map((row) => row.hash));
			checks.push(
				(this.deps.check ?? checkSearchBatch)(this.target.kind === 'anime' ? '' : this.target.imdbId, added.map((row) => row.hash), (change) => current() && this.update(change), {
					rdKey: keys.rd ?? null, adKey: keys.ad ?? null, torboxKey: keys.tb ?? null, premiumizeKey: keys.pm ?? null, offcloudKey: keys.oc ?? null, debridLinkKey: keys.dl ?? null,
				}).catch(() => undefined)
			);
		};
		const mark = (source: string, status: 'done' | 'error') => current() && this.set({ sources: markSourceStatus(this.state.sources, source, status) });

		const fromDmm = async () => {
			try {
				const { rows, notice, hasMore, episodes } = await this.request(part, page);
				if (!current()) return;
				this.reads.set(key, { page, hasMore });
				this.set({ hasMore, status: notice, ...(episodes && page === 0 && !this.state.animeEpisodes ? { animeEpisodes: episodes } : {}) });
				take(rows, DMM_SOURCE);
				mark(DMM_SOURCE, 'done');
			} catch (error) {
				if (!current()) return;
				this.reads.set(key, { page, hasMore: false });
				this.set({ hasMore: false, status: 'loaded', error: error instanceof Error ? error.message : 'The search failed. Try again later.' });
				mark(DMM_SOURCE, 'error');
			}
		};
		const fromAddon = async (source: ExternalSource) => {
			try {
				const complete = this.target.kind === 'season' ? await this.season(source, take, current) : (take(await askSource(source, this.target.imdbId, null, this.fetcher), source), true);
				mark(source, complete ? 'done' : 'error');
			} catch {
				mark(source, 'error');
			}
		};
		await Promise.all([fromDmm(), ...addons.map(fromAddon)]);
		// Asked once for all of them, where they can be used: the transfers are anyone's.
		if (keys.rd && listed.length && current() && this.deps.transferred) {
			checks.push(this.deps.transferred(listed).then((found) => current() && this.note(new Map([...found].map(([hash, there]) => [hash, { tbTransferred: true, tbTransferredHash: there }]))), () => undefined));
		}
		await Promise.all(checks);
		if (!current()) return;
		this.set({ rows: this.sort([...this.state.rows]), settled: true });
	}

	/** An addon answers one episode at a time: two at once until the season is through or it has nothing more. */
	private async season(source: ExternalSource, take: (rows: SearchResult[], source: string) => void, current: () => boolean): Promise<boolean> {
		if (this.target.kind !== 'season') return true;
		const { imdbId, season, episodeCounts } = this.target;
		const expected = episodeCounts[season] || 10;
		let failures = 0;
		let slow = 0;
		let empty = 0;
		for (let episode = 1; current() && episode <= expected + 10; episode += 2) {
			const asked = Date.now();
			const before = failures;
			const answers = await Promise.allSettled([episode, episode + 1].map((number) => askSource(source, imdbId, { season, episode: number }, this.fetcher)));
			failures += answers.filter((answer) => answer.status === 'rejected').length;
			if (failures === before && Date.now() - asked > SLOW_MS) slow++;
			let any = false;
			for (const answer of answers) {
				if (answer.status !== 'fulfilled' || answer.value.length === 0) continue;
				any = true;
				take(answer.value, source);
			}
			empty = any ? 0 : empty + 1;
			if (empty >= 2) break;
			if (failures + slow >= MAX_STRIKES) return failures === 0 && episode + 2 > expected;
			await new Promise((resolve) => setTimeout(resolve, this.deps.pause ?? 100));
		}
		return failures === 0;
	}
}

export { SearchUnavailable };
