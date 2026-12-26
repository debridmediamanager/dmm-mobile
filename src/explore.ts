import { airTime, type CalendarEpisode } from './calendar';
import type { ListEntry } from './lists';
import { TRAKT_API, TRAKT_CLIENT_ID } from './trakt';
import { episodeCode } from './titles';
import { DMM_ORIGIN } from './tvLink';
import { showAirDatesTitle } from './web/utils/infoMeta';
import { upcomingDigitalRelease, type MovieReleaseFields } from './web/utils/movieReleaseDates';

/** DMM web's browse, search, credits and related pages, read from the routes those pages read. */
export interface Shelf {
	title: string;
	entries: ListEntry[];
}

/** One page of shelves; every one opens as posters. */
export type ShelfSource =
	| { type: 'topic'; topic: string }
	| { type: 'genre'; genre: string }
	| { type: 'recent' }
	| { type: 'search'; query: string }
	| { type: 'related'; imdbId: string; kind: 'movie' | 'tv' }
	| { type: 'person'; slug: string };

type Fetch = (url: string, init?: { headers: Record<string, string> }) => Promise<{ status: number; json(): Promise<unknown> }>;
/** An aired episode's releases, from the calendar: its season's page, opened on the episode. */
export const episodeReleases = (ep: Pick<CalendarEpisode, 'imdbId' | 'show' | 'season' | 'episode'>) => ({ kind: 'tv' as const, imdbId: ep.imdbId, title: ep.show, season: ep.season, episode: ep.episode });

const defaultFetch = fetch as unknown as Fetch;

async function read(fetcher: Fetch, url: string, what: string, headers?: Record<string, string>): Promise<any> {
	const res = await fetcher(url, headers ? { headers } : undefined);
	if (res.status === 429) throw new Error(`${what} is asked for too often. Try again in a minute.`);
	if (res.status !== 200) throw new Error(`${what} could not be read (${res.status}).`);
	return res.json();
}

/** DMM web's /browse genres, by Trakt's slug. */
export const GENRES: readonly [slug: string, name: string][] = [
	['action', 'Action'], ['adventure', 'Adventure'], ['animation', 'Animation'], ['anime', 'Anime'], ['comedy', 'Comedy'], ['crime', 'Crime'],
	['documentary', 'Documentary'], ['donghua', 'Donghua'], ['drama', 'Drama'], ['family', 'Family'], ['fantasy', 'Fantasy'], ['history', 'History'],
	['holiday', 'Holiday'], ['horror', 'Horror'], ['music', 'Music'], ['musical', 'Musical'], ['mystery', 'Mystery'], ['none', 'None'],
	['romance', 'Romance'], ['science-fiction', 'Science Fiction'], ['short', 'Short'], ['sporting-event', 'Sporting Event'], ['superhero', 'Superhero'],
	['suspense', 'Suspense'], ['thriller', 'Thriller'], ['war', 'War'], ['western', 'Western'],
];

/** DMM web's browse terms (src/utils/browseTerms.ts), which its dashboard shows a changing few of. */
export const TOPICS: readonly string[] = (
	'action adventure all amazon animated animation anticipated apple astronomy base bbc best children collection comedies comedy crazy crime current dark disney ' +
	'documentaries documentary drama dreamworks exploration family fantasy feel freak funny good hbo history horror hulu imdb indie inspired intense kids latest max ' +
	'mindfuck most movie moviemeter mystery netflix nostalgic outer parody pirate pixar plot popular prime provoking quirky rated bluray releases romantic rotten sci ' +
	'scifi series shows sky space story stunning superhero ten thought thriller thrilling time today tomatoes top travel trippy twist visual war watched week weird ' +
	'japan korea thai chinese german uk india america french italian spanish russia brazil mexican canadian australia swedish dutch turkish irish polish belgian swiss ' +
	'norwegian danish finnish greek'
).split(' ');

const IMDB = /^tt\d+$/;
const kindOf = (type: unknown): ListEntry['kind'] => (type === 'movie' ? 'movie' : 'tv');

function entryOf(imdbId: unknown, kind: ListEntry['kind'], title: unknown, year?: unknown): ListEntry[] {
	if (typeof imdbId !== 'string' || !IMDB.test(imdbId)) return [];
	return [{ imdbId, kind, title: typeof title === 'string' && title ? title : '', ...(Number.isInteger(year) && (year as number) > 0 ? { year: year as number } : {}) }];
}

const once = (entries: ListEntry[]): ListEntry[] => {
	const seen = new Set<string>();
	return entries.filter((item) => !seen.has(item.imdbId) && Boolean(seen.add(item.imdbId)));
};

/** `show:tt22248376:Frieren: Beyond Journey's End` or `tv:tt0086759`: the title is the rest and may hold colons. */
export function parseBrowseKey(key: unknown): ListEntry[] {
	const match = typeof key === 'string' ? /^([^:]+):(tt\d+)(?::([\s\S]*))?$/.exec(key) : null;
	return match ? entryOf(match[2], kindOf(match[1]), match[3]) : [];
}

const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);
const shelf = (title: string, entries: ListEntry[]): Shelf[] => (entries.length ? [{ title, entries: once(entries) }] : []);

async function genreShelves(genre: string, fetcher: Fetch): Promise<Shelf[]> {
	const headers = { 'content-type': 'application/json', 'trakt-api-version': '2', 'trakt-api-key': TRAKT_CLIENT_ID };
	const reads = (['trending', 'popular'] as const).flatMap((order) => (['movies', 'shows'] as const).map((type) => ({ order, type })));
	const answers = await Promise.allSettled(
		reads.map(({ order, type }) => read(fetcher, `${TRAKT_API}/${type}/${order}?genres=${encodeURIComponent(genre)}&limit=20`, 'Trakt', headers))
	);
	// One list failing leaves the others, as on DMM web; all failing is an error, not an empty genre.
	const failed = answers.filter((answer): answer is PromiseRejectedResult => answer.status === 'rejected');
	if (failed.length === answers.length) throw failed[0].reason;
	return answers.flatMap((answer, index) => {
		if (answer.status === 'rejected') return [];
		const { order, type } = reads[index];
		const entries = list(answer.value).flatMap((row) => {
			const media = row?.movie ?? row?.show ?? row;
			return entryOf(media?.ids?.imdb, type === 'movies' ? 'movie' : 'tv', media?.title, media?.year);
		});
		return shelf(`${order === 'trending' ? 'Trending' : 'Popular'} ${type}`, entries);
	});
}

export async function fetchShelves(source: ShelfSource, fetcher: Fetch = defaultFetch): Promise<Shelf[]> {
	switch (source.type) {
		case 'topic': {
			const body = await read(fetcher, `${DMM_ORIGIN}/api/info/browse?search=${encodeURIComponent(source.topic)}`, 'This list');
			return Object.entries(body ?? {}).flatMap(([name, keys]) => shelf(name, list(keys).flatMap(parseBrowseKey)));
		}
		case 'genre':
			return genreShelves(source.genre, fetcher);
		case 'recent':
			return shelf('Recently updated', list(await read(fetcher, `${DMM_ORIGIN}/api/browse/recent`, 'Recently updated')).flatMap(parseBrowseKey));
		case 'search': {
			const body = await read(fetcher, `${DMM_ORIGIN}/api/search/title?keyword=${encodeURIComponent(source.query)}`, 'Search');
			return shelf('Results', list(body?.results).flatMap((row) => entryOf(row?.imdbid, kindOf(row?.type), row?.title, row?.year)));
		}
		case 'related': {
			const type = source.kind === 'tv' ? 'show' : 'movie';
			const body = await read(fetcher, `${DMM_ORIGIN}/api/related/${type}?imdbId=${source.imdbId}`, 'Related titles');
			return shelf('Related', list(body?.results).flatMap((row) => entryOf(row?.ids?.imdb, source.kind, row?.title, row?.year)));
		}
		case 'person': {
			const body = await read(fetcher, `${DMM_ORIGIN}/api/person/${encodeURIComponent(source.slug)}`, 'Credits');
			const credits = (rows: unknown, kind: ListEntry['kind']) => list(rows).flatMap((row) => entryOf(row?.ids?.imdb, kind, row?.title, row?.year));
			return [...shelf('Movies', credits(body?.movies, 'movie')), ...shelf('Shows', credits(body?.shows, 'tv'))];
		}
	}
}

export interface Credit {
	name: string;
	/** The character or the job. */
	role: string;
	/** Trakt's id of the person; without one there is no credits page. */
	slug?: string;
	photo?: string;
}

/** DMM web's info pages: the title's facts, who made it, then who is in it. */
export interface TitleDetails {
	facts: string[];
	/** A show's first and last air dates, as DMM web's info page words them. */
	aired: string;
	genres: string[];
	people: Credit[];
}

export async function fetchDetails(imdbId: string, kind: 'movie' | 'tv', fetcher: Fetch = defaultFetch): Promise<TitleDetails> {
	const body = await read(fetcher, `${DMM_ORIGIN}/api/info/${kind === 'tv' ? 'show' : 'movie'}-details?imdbId=${imdbId}`, 'Cast');
	const people = new Map<string, Credit>();
	const add = (row: any, role: unknown) => {
		if (typeof row?.name !== 'string' || !row.name) return;
		const slug = typeof row.slug === 'string' && row.slug ? row.slug : undefined;
		const known = people.get(row.name);
		const text = typeof role === 'string' ? role : '';
		if (known) {
			if (text && !known.role.split(' · ').includes(text)) known.role = [known.role, text].filter(Boolean).join(' · ');
			known.slug ??= slug;
			known.photo ??= photoOf(row);
			return;
		}
		people.set(row.name, { name: row.name, role: text, slug, photo: photoOf(row) });
	};
	add(body?.director, 'Director');
	for (const row of list(body?.creators)) add(row, 'Creator');
	for (const row of list(body?.cast)) add(row, row?.character);
	const plural = (n: unknown, one: string) => (Number.isInteger(n) && (n as number) > 0 ? [`${n} ${one}${n === 1 ? '' : 's'}`] : []);
	return {
		facts: [
			...(Number.isInteger(body?.runtime) && body.runtime > 0 ? [`${body.runtime} min`] : []),
			...plural(body?.numberOfSeasons, 'season'),
			...plural(body?.numberOfEpisodes, 'episode'),
			...(typeof body?.status === 'string' && body.status ? [body.status] : []),
			...(typeof body?.voteAverage === 'number' && body.voteAverage > 0 ? [`TMDB ${body.voteAverage.toFixed(1)}`] : []),
		],
		aired: kind === 'tv' ? showAirDatesTitle({ firstAirDate: text(body?.firstAirDate), lastAirDate: text(body?.lastAirDate) }) : '',
		genres: list(body?.genres).flatMap((genre) => (typeof genre?.name === 'string' ? [genre.name] : [])),
		people: [...people.values()],
	};
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The trailer DMM names for a title (/api/info/movie and /show), YouTube only as on DMM web. */
export function trailerUrl(info: Record<string, unknown>): string | null {
	const id = /(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]+)/.exec(text(info.trailer))?.[1];
	return id ? `https://www.youtube.com/watch?v=${id}` : null;
}

interface Airing {
	code: string;
	at: NonNullable<ReturnType<typeof airTime>>;
}
function airing(episode: any): Airing | null {
	const at = airTime(episode?.first_aired);
	return at && Number.isInteger(episode.season_number) && Number.isInteger(episode.episode_number) ? { at, code: episodeCode(episode.season_number, episode.episode_number) } : null;
}
const airDay = ({ at }: Airing): string => {
	const date = new Date(at.airsAt);
	const day = date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
	return at.timed ? `${day}, ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : day;
};

/** What DMM web's title pages say is still to come: a film's digital release, or a show's next episode, else its last.
 * (Its status, Ended or Planned, is among the facts above.) `detail` explains it in words. */
export function comingUp(info: Record<string, unknown>, kind: 'movie' | 'tv', now = Date.now()): { label: string; detail: string } | null {
	if (kind === 'movie') {
		const digital = upcomingDigitalRelease({ ...(info as MovieReleaseFields), year: String(info.year ?? '') }, new Date(now));
		return digital && { label: digital.label, detail: digital.title };
	}
	const next = airing(info.next_episode_to_air);
	if (next && next.at.airsAt > now) {
		const label = `Next: ${next.code} · ${airDay(next)}`;
		return { label, detail: label };
	}
	if (info.status !== 'Returning Series') return null;
	// An answer read before the "next" episode aired: that one is the last now.
	const last = next ?? airing(info.last_episode_to_air);
	return last && { label: `Airing (last ${last.code})`, detail: `Last aired ${airDay(last)}` };
}

const photoOf = (row: any): string | undefined => (typeof row?.profilePath === 'string' && row.profilePath.startsWith('/') ? `https://image.tmdb.org/t/p/w185${row.profilePath}` : undefined);

export interface AnimeEntry {
	/** DMM's page id: an AniDB number, or `mal-<id>` for an entry AniDB lacks. */
	id: string;
	title: string;
	type: string;
	poster?: string;
}

/** DMM web's /anime page: the entries it updated last. */
export async function fetchRecentAnime(fetcher: Fetch = defaultFetch): Promise<AnimeEntry[]> {
	const body = await read(fetcher, `${DMM_ORIGIN}/api/anime/recent`, 'Anime');
	return list(body?.results).flatMap((row) => {
		const id = row?.anidb_id ? String(row.anidb_id) : row?.mal_id ? `mal-${row.mal_id}` : '';
		return id && typeof row.title === 'string' ? [{ id, title: row.title, type: typeof row.type === 'string' ? row.type : '', ...(row.poster_url ? { poster: row.poster_url as string } : {}) }] : [];
	});
}
