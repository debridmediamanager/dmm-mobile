import type { ListEntry } from './lists';
import { documentStore } from './playback';
import type { CacheStore } from './titleIndex';
import { DMM_ORIGIN } from './tvLink';

/**
 * Movies and Shows: DMM web's /trakt/movies and /trakt/shows pages. Both read /api/info/trakt?browse=movies|shows,
 * DMM's copy of Trakt's public lists (box office, popular, trending, most played, watched and favorited, anticipated),
 * and show them as one grid with each title once.
 */
export type BrowseKind = 'movies' | 'shows';

type Fetch = (url: string) => Promise<{ status: number; json(): Promise<unknown> }>;
const defaultFetch = fetch as unknown as Fetch;

/** DMM's server reads Trakt again every 10 minutes, and the lists move by the day. */
export const BROWSE_TTL = 3600 * 1000;

/** As DMM web: movies by their release date, shows by first aired, else the year's first day. */
function dateOf(media: any): number {
	const parsed = Date.parse(media?.released || media?.first_aired || '');
	if (!isNaN(parsed)) return parsed;
	return Number.isInteger(media?.year) ? Date.parse(`${media.year}-01-01`) : 0;
}

/**
 * DMM web's rankItems: each title once, released ones newest first, then the upcoming ones (Most Anticipated) soonest
 * first; ties go to the title on more of the lists.
 */
export function rankBrowse(body: any, now: number): ListEntry[] {
	const kind: ListEntry['kind'] = body?.mediaType === 'show' ? 'tv' : 'movie';
	const seen = new Map<string, { entry: ListEntry; at: number; lists: number }>();
	for (const category of Array.isArray(body?.categories) ? body.categories : []) {
		for (const items of Object.values(category?.results ?? {})) {
			for (const item of Array.isArray(items) ? items : []) {
				// Wrapped ({ watchers, movie }) or bare (popular), as Trakt answers each list.
				const media = item?.movie ?? item?.show ?? item;
				const imdbId = media?.ids?.imdb;
				if (typeof imdbId !== 'string' || !/^tt\d+$/.test(imdbId)) continue;
				const found = seen.get(imdbId);
				if (found) found.lists++;
				else {
					const title = typeof media.title === 'string' && media.title ? media.title : imdbId;
					seen.set(imdbId, { entry: { imdbId, kind, title, ...(Number.isInteger(media.year) && media.year > 0 ? { year: media.year } : {}) }, at: dateOf(media), lists: 1 });
				}
			}
		}
	}
	return [...seen.values()]
		.sort((a, b) => {
			const upcoming = a.at > now;
			if (upcoming !== b.at > now) return upcoming ? 1 : -1;
			return (upcoming ? a.at - b.at : b.at - a.at) || b.lists - a.lists;
		})
		.map(({ entry }) => entry);
}

/** A tile: its title and year, and whether the library holds it. */
export function browseCard(entry: ListEntry, held: boolean) {
	const name = `${entry.title}${entry.year ? ` (${entry.year})` : ''}`;
	return {
		title: entry.title,
		detail: [entry.year, held ? 'In library' : ''].filter(Boolean).join(' · '),
		label: `${name}, ${entry.kind === 'tv' ? 'show' : 'film'}${held ? ', in your library' : ''}`,
	};
}

export interface Browsed {
	/** When DMM answered (ms). */
	at: number;
	entries: ListEntry[];
}

/** The last answer for each page and DMM server, kept on the device so a page opens at once and offline. */
export class BrowseStore {
	private kept: Record<string, Browsed> | null = null;

	constructor(
		private readonly store: CacheStore = documentStore('browse-v1.json'),
		private readonly fetcher: Fetch = defaultFetch,
		private readonly now: () => number = Date.now
	) {}

	private async load(): Promise<Record<string, Browsed>> {
		if (!this.kept) {
			const text = await this.store.read().catch(() => null);
			try {
				this.kept = (text && JSON.parse(text)) || {};
			} catch {
				this.kept = {};
			}
		}
		return this.kept!;
	}

	/** What DMM answered last for this page, however old. */
	async cached(kind: BrowseKind): Promise<Browsed | undefined> {
		return (await this.load())[`${DMM_ORIGIN} ${kind}`];
	}

	stale(browsed: Browsed): boolean {
		return this.now() - browsed.at > BROWSE_TTL;
	}

	/** DMM's answer now, ranked and kept. */
	async fetch(kind: BrowseKind): Promise<Browsed> {
		const key = `${DMM_ORIGIN} ${kind}`;
		let res: Awaited<ReturnType<Fetch>>;
		try {
			res = await this.fetcher(`${DMM_ORIGIN}/api/info/trakt?browse=${kind}`);
		} catch {
			throw new Error('DMM cannot be reached. Check your connection and try again.');
		}
		if (res.status !== 200) throw new Error(`DMM could not list ${kind} (${res.status}). Try again in a minute.`);
		const browsed = { at: this.now(), entries: rankBrowse(await res.json(), this.now()) };
		const kept = await this.load();
		kept[key] = browsed;
		void this.store.write(JSON.stringify(kept)).catch(() => undefined);
		return browsed;
	}
}

export const browse = new BrowseStore();
