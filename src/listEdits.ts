import { traktEntries, type ListEntry, type TrackerList } from './lists';
import type { TraktReply } from './trackerSync';
import type { Tracker } from './watched';

/**
 * The lists beyond what every sync reads (src/lists.ts): Trakt's collection, Simkl's custom lists, and adding a
 * title to or taking it off a list. Trakt's shapes are its API reference's; Simkl's are api.simkl.org's
 * (add-to-list, remove-from-history, custom-lists) and DMM web's recorded answers.
 */
export interface ListTracker {
	api: { id: Tracker; name: string };
	account: { readonly readOnly?: boolean };
	lists(): TrackerList[];
	ask(method: 'GET' | 'POST', path: string, body?: unknown): Promise<TraktReply>;
	readAll(path: string): Promise<any[]>;
	upToDate(): Promise<boolean>;
	edited(change: (lists: TrackerList[]) => TrackerList[]): Promise<void>;
}

type Asker = Pick<ListTracker, 'ask'>;

/** What the user owns by Trakt's word, films and shows together, newest first (DMM web's /trakt/collection). */
export async function traktCollection(tracker: Pick<ListTracker, 'readAll'>): Promise<ListEntry[]> {
	const rows = [...(await tracker.readAll('/sync/collection/movies')), ...(await tracker.readAll('/sync/collection/shows'))];
	return traktEntries(rows.map((row) => ({ ...row, listed_at: row?.last_collected_at ?? row?.collected_at }))).sort((a, b) => (b.added ?? 0) - (a.added ?? 0));
}

export interface SimklCustomList {
	id: number;
	name: string;
	count: number;
	/** Whose it is, when it is not the user's own. */
	owner?: string;
	media: string;
	canAdd: boolean;
	canRemove: boolean;
}

const PAGE_SIZE = 500;
/** Simkl serves no list past its 10,000th title. */
const LAST_PAGE = 20;

const refusal = (reply: TraktReply): Error | null => {
	const code = reply.data?.error;
	// Reading with a free account is answered 200 with this instead of the list.
	if (code === 'premium_only') return new Error('Simkl keeps custom lists for its PRO and VIP members.');
	if (code === 'private_list') return new Error('This list is private.');
	if (code === 'insufficient_scope') return new Error('Simkl lets DMM Mobile only read your library. Disconnect and connect Simkl again to allow updates.');
	if (code === 'oauth2_token_required' || reply.status === 401) return new Error('Simkl signed DMM Mobile out: connect again.');
	if (reply.status === 404) return new Error('This list is gone.');
	if (code === 'max_items' || code === 'max_items_total') return new Error('Simkl says this list is full.');
	if (code === 'no_access' || code === 'list_error') return new Error('Simkl takes no changes to this list from you.');
	return reply.status === 200 || reply.status === 201 ? null : new Error(`Simkl answered ${reply.status}.`);
};

/** All pages: Simkl's page count is the truth, a page may come back short. */
async function simklPages(tracker: Asker, path: string, field: 'lists' | 'items'): Promise<{ rows: any[]; first: any }> {
	const rows: any[] = [];
	let first: any;
	for (let page = 1, last = 1; page <= last; page++) {
		const reply = await tracker.ask('GET', `${path}${path.includes('?') ? '&' : '?'}page=${page}&limit=${PAGE_SIZE}`);
		const error = refusal(reply);
		if (error) throw error;
		first ??= reply.data;
		rows.push(...(Array.isArray(reply.data?.[field]) ? reply.data[field] : []));
		last = Math.min(LAST_PAGE, Number(reply.data?.pagination?.total_pages) || 1);
	}
	return { rows, first };
}

/** Every custom list the user owns, follows or helps with. */
export async function simklCustomLists(tracker: Asker): Promise<SimklCustomList[]> {
	const settings = await tracker.ask('GET', '/users/settings');
	const error = refusal(settings);
	if (error) throw error;
	const user = Number(settings.data?.account?.id);
	if (!user) throw new Error('Simkl did not say whose account this is.');
	const { rows } = await simklPages(tracker, `/lists/user/${user}?sort=updated&followed=true&collaborants=true`, 'lists');
	return rows.flatMap((row): SimklCustomList[] => {
		if (!Number.isInteger(row?.id)) return [];
		const own = row.role ? row.role === 'owner' : row.user?.id === user;
		const may: string[] = Array.isArray(row.permissions) ? row.permissions : own ? ['full'] : [];
		// Simkl fills these itself and takes no edits to them.
		const editable = row.type !== 'recommendations' && row.type !== 'auto';
		const can = (what: string) => editable && (may.includes('full') || may.includes(what));
		return [{ id: row.id, name: String(row.name ?? ''), count: Number(row.counts?.items) || 0, media: String(row.media_type ?? ''), canAdd: can('add'), canRemove: can('delete'), ...(own || !row.user?.name ? {} : { owner: String(row.user.name) }) }];
	});
}

/** One custom list in its owner's order. `unlinked` counts titles without an IMDb id, which have no page here; `owner`, whose list it is, is half of its address. Simkl meters each read: only when it is opened. */
export async function simklCustomList(tracker: Asker, id: number): Promise<{ items: ListEntry[]; unlinked: number; owner?: number }> {
	const { rows, first } = await simklPages(tracker, `/lists/${id}`, 'items');
	const owner = Number(first?.user?.id);
	const seen = new Set<string>();
	const items = rows.flatMap((row): ListEntry[] => {
		const imdbId = row?.ids?.imdb;
		if (typeof imdbId !== 'string' || !/^tt\d+$/.test(imdbId) || seen.has(imdbId)) return [];
		seen.add(imdbId);
		const film = row.type === 'movie' || row.type === 'movies' || row.anime_type === 'movie';
		return [{ imdbId, kind: film ? 'movie' : 'tv', title: String(row.title ?? imdbId), ...(Number.isInteger(row.year) && row.year > 0 ? { year: row.year } : {}) }];
	});
	return { items, unlinked: rows.filter((row) => !/^tt\d+$/.test(String(row?.ids?.imdb ?? ''))).length, ...(owner ? { owner } : {}) };
}

const titleBody = (entry: ListEntry, extra: object = {}) => {
	const item = { ...extra, ids: { imdb: entry.imdbId } };
	return entry.kind === 'movie' ? { movies: [item] } : { shows: [item] };
};

const unknownTo = (reply: TraktReply, name: string) => {
	const missing = reply.data?.not_found;
	// By type for the watchlists, one list for Simkl's custom lists.
	if (missing?.length || missing?.movies?.length || missing?.shows?.length || missing?.anime?.length) throw new Error(`${name} does not know this title.`);
};

/** Adds a title to a Simkl custom list or takes it off. */
export async function editSimklCustomList(tracker: Asker, id: number, entry: ListEntry, add: boolean): Promise<void> {
	const reply = await tracker.ask('POST', `/lists/${id}/items${add ? '' : '/remove'}`, titleBody(entry));
	const error = refusal(reply);
	if (error) throw error;
	if (reply.data?.wrong_type?.length) throw new Error('This list takes another kind of title.');
	// Taken off already counts as done.
	if (add) unknownTo(reply, 'Simkl');
}

/** The lists a title can be put on or taken off here: Trakt's watchlist and own lists, Simkl's Plan to Watch. */
export const editable = (list: TrackerList): boolean => list.kind === 'watchlist' || list.kind === 'own';

export const holds = (list: TrackerList, imdbId: string): boolean => list.items.some((item) => item.imdbId === imdbId);

const SIMKL_PLAN: TrackerList = { id: 'plantowatch', name: 'Plan to Watch', kind: 'watchlist', items: [] };

/** What a title's list sheet offers for one tracker. A title Simkl already files as Watching, Completed... stays there: Plan to Watch would replace it. */
export function listChoices(tracker: Pick<ListTracker, 'api' | 'account' | 'lists'>, imdbId: string): { lists: TrackerList[]; status?: string } {
	if (tracker.account.readOnly) return { lists: [] };
	const lists = tracker.lists();
	if (tracker.api.id !== 'simkl') return { lists: lists.filter(editable) };
	const status = lists.find((list) => list.kind === 'status' && holds(list, imdbId));
	return status ? { lists: [], status: status.name } : { lists: [lists.find((list) => list.id === SIMKL_PLAN.id) ?? SIMKL_PLAN] };
}

const withEntry = (list: TrackerList, entry: ListEntry, add: boolean, now: number): TrackerList => {
	const others = list.items.filter((item) => item.imdbId !== entry.imdbId);
	// `updatedAt` goes, so the next sync reads the list again rather than keep this guess.
	return { ...list, updatedAt: undefined, items: !add ? others : list.kind === 'watchlist' ? [{ ...entry, added: now }, ...others] : [...others, { ...entry, added: now }] };
};

/**
 * Puts a title on a list or takes it off, at the tracker and then here. `watchedHere`: some of it is marked watched,
 * which a removal from Simkl's Plan to Watch would erase, since Simkl removes the title with its history.
 */
export async function editList(tracker: ListTracker, list: TrackerList, entry: ListEntry, add: boolean, watchedHere = false, now = Date.now()): Promise<void> {
	const { name } = tracker.api;
	const done = (reply: TraktReply) => {
		if (reply.status === 420) throw new Error('Trakt says this list is full (420). Trakt VIP raises the limit.');
		if (reply.status === 404) throw new Error('This list is gone.');
		if (reply.status !== 200 && reply.status !== 201) throw new Error(`${name} answered ${reply.status}.`);
		if (add) unknownTo(reply, name);
	};
	if (tracker.api.id === 'trakt') {
		const path = list.kind === 'watchlist' ? '/sync/watchlist' : `/users/me/lists/${list.id}/items`;
		done(await tracker.ask('POST', `${path}${add ? '' : '/remove'}`, titleBody(entry)));
	} else {
		// Both edits act on the title's one status, so they need the status it has now, not the one read a while ago.
		if (!(await tracker.upToDate())) throw new Error('Simkl could not be read, so nothing was changed.');
		const status = tracker.lists().find((other) => holds(other, entry.imdbId));
		if (status && status.kind === 'status') throw new Error(`Simkl has this as ${status.name}. Change it on Simkl.`);
		if (Boolean(status) === add) return;
		if (!add && watchedHere) throw new Error('Removing this would erase its watched history on Simkl. Remove it on Simkl.');
		done(await tracker.ask('POST', add ? '/sync/add-to-list' : '/sync/history/remove', titleBody(entry, add ? { to: 'plantowatch' } : {})));
	}
	await tracker.edited((lists) => {
		if (!lists.some((other) => other.id === list.id)) return add ? [withEntry({ ...list, items: [] }, entry, true, now), ...lists] : lists;
		return lists.map((other) => (other.id === list.id ? withEntry(other, entry, add, now) : other));
	});
}
