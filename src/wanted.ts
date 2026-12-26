import type { SimklForDmm } from './simkl';
import { callDmm, DmmError, type DmmFetch } from './dmmCall';
import type { SeasonProgress } from './web/utils/wantedProgress';
import { wantedUnread, type WantedSummary, type WantedUnread } from './web/utils/wantedUnread';

/** DMM web's Wanted page and buttons (dmm src/pages/wanted.tsx, src/components/WantedButton.tsx): the titles a sponsor's zurg fetches. */
export interface WantedItem {
	id: string;
	imdbId: string;
	kind: 'movie' | 'show';
	title: string;
	/** null wants every season, but for those in `except`. */
	seasons: number[] | null;
	except?: number[];
	createdAt: string;
	fulfilledAt: string | null;
	fulfilled: { release: string; resolution?: string; upgradeTo?: string } | null;
	lastPolledAt: string | null;
	pins?: { id: string; release: string; season?: number; episode?: number }[];
	progress?: SeasonProgress[];
}
export interface FollowedList {
	id: string;
	url: string;
	name: string;
	count: number;
	added: number;
	syncedAt: string | null;
	error: string | null;
}
export interface FollowResult {
	name: string;
	count: number;
	added: number;
	alreadyWanted: number;
	overCap: number;
	noImdbId: number;
}
export interface ImportResult {
	app: 'radarr' | 'sonarr';
	found: number;
	added: number;
	alreadyWanted: number;
	overCap: number;
	noImdbId: number;
	notAvailable: number;
	seasonsTmdbLacks: { title: string; seasons: number[] }[];
}
export interface WantedEvent {
	at: string;
	kind: string;
	reason: string;
	detail: string;
	release: string;
	torrent: boolean;
	season?: number;
	episode?: number;
	pack: boolean;
	resolution: string;
}
export interface WantedHistory {
	seasons: { season: number; have: number[]; missing: number[] }[];
	events: WantedEvent[];
}
export type WantedChange = { delete: true } | { seasons: number[] | null; except?: number[] };

/** The routes behind the page; every one needs an active sponsorship's token. */
export function wantedApi(token: () => Promise<string | null>, fetcher?: DmmFetch) {
	const call = async (path: string, init: { method?: string; headers?: Record<string, string>; json?: unknown; body?: any } = {}) => {
		const sponsor = await token();
		if (!sponsor) throw new DmmError('This DMM API key has no active sponsorship right now.', 401);
		return callDmm(`/api/wanted${path}`, { ...init, headers: { ...init.headers, 'x-dmm-sponsor': sponsor } }, fetcher);
	};
	const id = (imdbId: string) => `?imdbId=${encodeURIComponent(imdbId)}`;
	return {
		/** `takes`: what the zurg that last read the list said it can take, `nzb` or `torrent`; null when it did not say. */
		async list(): Promise<{ items: WantedItem[]; lastPolledAt: string | null; takes: string[] | null }> {
			const data = await call('');
			return { items: Array.isArray(data.items) ? data.items : [], lastPolledAt: data.lastPolledAt ?? null, takes: Array.isArray(data.takes) ? data.takes : null };
		},
		/** The list in one row, without its titles. */
		status: (): Promise<WantedSummary> => call('/status'),
		async one(imdbId: string): Promise<WantedItem | null> {
			const data = await call(id(imdbId));
			return (Array.isArray(data.items) ? (data.items as WantedItem[]) : []).find((item) => item.imdbId === imdbId) ?? null;
		},
		/** The item as it is now, null once it is off the list. */
		async change(title: { imdbId: string; kind: 'movie' | 'show'; title: string }, change: WantedChange): Promise<WantedItem | null> {
			if ('delete' in change) {
				await call(id(title.imdbId), { method: 'DELETE' });
				return null;
			}
			return (await call('', { method: 'POST', json: { ...title, ...change } })).item;
		},
		remove: async (imdbIds: string[]): Promise<void> => void (await (imdbIds.length === 1 ? call(id(imdbIds[0]), { method: 'DELETE' }) : call('', { method: 'DELETE', json: { imdbIds } }))),
		async lists(): Promise<FollowedList[]> {
			const data = await call('/lists');
			return Array.isArray(data.lists) ? data.lists : [];
		},
		/** Follows a list by its page's address, or reads one already followed again. `simkl`: a Simkl link made for DMM, which it keeps to read the list with. */
		follow: (url: string, simkl?: SimklForDmm): Promise<FollowResult> => call('/lists', { method: 'POST', json: { url, ...(simkl ? { simkl } : {}) } }),
		unfollow: async (listId: string): Promise<void> => void (await call(`/lists?id=${encodeURIComponent(listId)}`, { method: 'DELETE' })),
		history: (itemId: string): Promise<WantedHistory> => call(`/history?id=${encodeURIComponent(itemId)}`),
		/** `database`: a Radarr or Sonarr backup's .db member as the zip holds it. The rest of the backup, its API key included, stays here. */
		importDatabase: (database: Uint8Array): Promise<ImportResult> => call('/import', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: database }),
	};
}
export type WantedApi = ReturnType<typeof wantedApi>;

/** Whether the button for `season` (none: the film, or the whole show) is on. */
export function isWanted(item: WantedItem | null, kind: 'movie' | 'show', season?: number): boolean {
	if (!item) return false;
	if (kind === 'movie') return true;
	const except = item.except ?? [];
	if (season === undefined) return item.seasons === null && !except.length;
	return item.seasons === null ? !except.includes(season) : item.seasons.includes(season);
}

/** What pressing that button asks for: one season is added beside the show's others, or left out of a show wanted whole. */
export function toggled(item: WantedItem | null, kind: 'movie' | 'show', season?: number): WantedChange {
	const wanted = isWanted(item, kind, season);
	const except = item?.except ?? [];
	const others = item?.seasons?.filter((each) => each !== season) ?? [];
	const whole = season !== undefined && item?.seasons === null;
	if (wanted && (season === undefined || (!whole && others.length === 0))) return { delete: true };
	if (whole) return { seasons: null, except: wanted ? [...except, season].sort((a, b) => a - b) : except.filter((each) => each !== season) };
	return { seasons: season === undefined ? null : wanted ? others : [...others, season] };
}

export function wantLabel(wanted: boolean, kind: 'movie' | 'show', season?: number): string {
	if (kind === 'movie') return wanted ? 'Wanted' : 'Want';
	if (season === undefined) return wanted ? 'Wanted: all seasons' : 'Want all seasons';
	return wanted ? `Wanted: S${season}` : `Want S${season}`;
}

/** One title's buttons and the list follow each other's changes. */
type Changed = (imdbId: string, item: WantedItem | null) => void;
const listeners = new Set<Changed>();
export const onWantedChange = (listener: Changed): (() => void) => {
	listeners.add(listener);
	return () => void listeners.delete(listener);
};
export const wantedChanged: Changed = (imdbId, item) => listeners.forEach((listener) => listener(imdbId, item));

export const STATUSES: Record<'all' | 'waiting' | 'fetched' | 'upgrade', [label: string, test: (item: WantedItem) => boolean]> = {
	all: ['All', () => true],
	waiting: ['Not fetched yet', (item) => !item.fulfilledAt],
	fetched: ['Fetched', (item) => Boolean(item.fulfilledAt)],
	upgrade: ['Waiting for an upgrade', (item) => Boolean(item.fulfilled?.upgradeTo)],
};
export const SORTS: Record<'added' | 'oldest' | 'title' | 'fetched', [label: string, compare: (a: WantedItem, b: WantedItem) => number]> = {
	added: ['Recently added', (a, b) => b.createdAt.localeCompare(a.createdAt)],
	oldest: ['Oldest first', (a, b) => a.createdAt.localeCompare(b.createdAt)],
	title: ['Title', (a, b) => a.title.localeCompare(b.title)],
	fetched: ['Recently fetched', (a, b) => (b.fulfilledAt ?? '').localeCompare(a.fulfilledAt ?? '')],
};
export type WantedQuery = { kind: WantedItem['kind']; search: string; status: keyof typeof STATUSES; sort: keyof typeof SORTS };
export const shownItems = (items: readonly WantedItem[], { kind, search, status, sort }: WantedQuery): WantedItem[] => {
	const needle = search.trim().toLowerCase();
	return items.filter((item) => item.kind === kind && STATUSES[status][1](item) && item.title.toLowerCase().includes(needle)).sort(SORTS[sort][1]);
};

export function seasonsLabel(item: WantedItem): string {
	if (item.seasons === null) {
		const except = item.except ?? [];
		if (!except.length) return 'All seasons';
		if (except.every((season, index) => season === index + 1)) return `Season ${except.length + 1} on`;
		return `All seasons but ${except.join(', ')}`;
	}
	// On the list only for releases sent from its Easynews results.
	if (!item.seasons.length) {
		const pins = item.pins?.length ?? 0;
		return `${pins} episode${pins === 1 ? '' : 's'} sent to zurg`;
	}
	return `Season${item.seasons.length > 1 ? 's' : ''} ${item.seasons.join(', ')}`;
}

/** When a zurg last read the list, empty or not. */
export const lastRead = (items: readonly WantedItem[], polledAt: string | null): string | null =>
	[polledAt, ...items.map((item) => item.lastPolledAt)].filter((at): at is string => Boolean(at)).sort().at(-1) ?? null;

const n = (value: number) => value.toLocaleString('en-US');
const titles = (value: number) => `${n(value)} title${value === 1 ? '' : 's'}`;

export function followSummary(result: FollowResult): string {
	const parts = [`Following ${result.name} (${titles(result.count)}): ${n(result.added)} added`];
	if (result.alreadyWanted) parts.push(`${n(result.alreadyWanted)} already wanted`);
	if (result.overCap) parts.push(`${n(result.overCap)} did not fit, the list is full; they are added once there is room`);
	return `${parts.join(', ')}.${result.noImdbId ? ` ${n(result.noImdbId)} left out for having no IMDb id.` : ''}`;
}

export function importSummary(result: ImportResult): string {
	const parts = [`${result.app === 'radarr' ? 'Radarr' : 'Sonarr'} is searching for ${titles(result.found)}: ${n(result.added)} added`];
	if (result.alreadyWanted) parts.push(`${n(result.alreadyWanted)} already wanted`);
	if (result.overCap) parts.push(`${n(result.overCap)} did not fit, the list is full`);
	let text = `${parts.join(', ')}.`;
	if (result.noImdbId) text += ` ${n(result.noImdbId)} left out for having no IMDb id.`;
	if (result.notAvailable) text += ` ${n(result.notAvailable)} not released yet, which Radarr would not search either.`;
	const lacking = result.seasonsTmdbLacks ?? [];
	if (lacking.length) {
		const seasons = lacking.reduce((sum, show) => sum + show.seasons.length, 0);
		text += ` ${n(seasons)} season${seasons === 1 ? '' : 's'} of ${lacking.map((show) => show.title).join(', ')} will not be fetched: TMDB numbers them differently from Sonarr. Pick their seasons on their pages instead.`;
	}
	return text;
}

/** The addresses DMM reads a connected Trakt account's lists by. Their owner has to have them public. */
export const traktListUrl = (list: { id: string; kind: string }, slug: string | undefined): string | null =>
	list.kind === 'watchlist' ? (slug ? `https://trakt.tv/users/${slug}/watchlist` : null) : /^\d+$/.test(list.id) ? `https://trakt.tv/lists/${list.id}` : null;

/** A Simkl list's page, the address DMM follows it by (DMM web's /simkl/list/<id>). */
export const simklListUrl = (owner: number, id: number): string => `https://simkl.com/${owner}/list/${id}`;

/**
 * DMM reads a Simkl list with a Simkl sign-in it keeps. Without a working one it refuses with these words (dmm
 * src/services/wantedLists.ts), and a DMM that takes a link from the app says so (needsSimklLink). An older one needs
 * the sign-in made on its site.
 */
export const needsSimklOnDmm = (error: unknown): boolean => error instanceof Error && /Sign in to Simkl on DMM/.test(error.message);

export const needsSimklLink = (error: unknown): boolean => error instanceof DmmError && error.data?.simklSignIn === true;

/** What keeps the Home warning closed after it was dismissed. */
export interface BannerStore {
	read(): Promise<string | null>;
	write(text: string): Promise<void>;
}
/** As DMM web: long enough not to nag, short enough to remind. */
const DISMISS_FOR_MS = 7 * 24 * 3600 * 1000;

/** Whether Home warns that nothing on the wanted list is being fetched: DMM web's WantedUnreadBanner. Never an error of its own. */
export async function unreadWarning(api: Pick<WantedApi, 'status'>, store: BannerStore, now = Date.now()): Promise<WantedUnread | null> {
	const dismissed = Number(await store.read().catch(() => null));
	if (dismissed && now - dismissed < DISMISS_FOR_MS) return null;
	return api.status().then((summary) => wantedUnread(summary, now), () => null);
}

/** A file's bytes as the little of Blob that reading a zip needs: React Native's own Blob cannot be read. */
export function bytesAsBlob(bytes: Uint8Array): Blob & { bytes: Uint8Array } {
	return {
		bytes,
		size: bytes.byteLength,
		slice: (start = 0, end = bytes.byteLength) => bytesAsBlob(bytes.subarray(start, end)),
		arrayBuffer: async () => bytes.slice().buffer,
	} as unknown as Blob & { bytes: Uint8Array };
}
