import { providerCall, ProviderApiError, RD_REFUSED } from './providerApi';
import { DMM_ORIGIN } from './tvLink';
import type { MusicAlbum, MusicTrack } from './webStubs/pages/api/music/library';
import type { MusicAlbumSummary, MusicPlaylistSummary, MusicTrackRow } from './webStubs/utils/musicRows';
import { LoginChanged, whileSame } from './dmmCall';

/** DMM web's /music: its catalogue, which anyone may read, and one account's likes, playlists and history. */

interface Answer {
	ok: boolean;
	status: number;
	json(): Promise<unknown>;
}
export type MusicSend = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<Answer>;
const defaultSend: MusicSend = (url, init) => fetch(url, init);

export type AlbumType = 'all' | 'album' | 'ep' | 'single' | 'compilation';
export type AlbumSort = 'recent' | 'name' | 'artist' | 'year';
export interface AlbumPage {
	albums: MusicAlbum[];
	totalAlbums: number;
	totalTracks: number;
	hasMore: boolean;
}
export interface ArtistHit {
	mbid: string;
	name: string;
	albumCount: number;
	coverUrl: string | null;
}
export interface MusicHits {
	artists: ArtistHit[];
	albums: MusicAlbum[];
	tracks: { track: MusicTrack; album: MusicAlbum }[];
}

/** Covers DMM serves itself come as paths. */
export const coverUri = (url: string | null | undefined): string | undefined => (url ? (url.startsWith('/') ? DMM_ORIGIN + url : url) : undefined);

async function read<T>(path: string, send: MusicSend): Promise<T> {
	const response = await send(`${DMM_ORIGIN}/api/music/${path}`);
	if (!response.ok) throw new Error(response.status === 404 ? 'Not in the catalogue any more.' : `Music could not be read (${response.status}).`);
	return (await response.json()) as T;
}
export const fetchAlbums = (sort: AlbumSort, type: AlbumType, page: number, limit = 48, send = defaultSend) =>
	read<AlbumPage>(`library?summary=1&page=${page}&limit=${limit}&sortBy=${sort}${type === 'all' ? '' : `&type=${type}`}`, send);
/** One album with its tracks; lists and searches leave them out. */
export const fetchAlbum = async (hash: string, send = defaultSend): Promise<MusicAlbum> => {
	const [album] = (await read<AlbumPage>(`library?hash=${encodeURIComponent(hash)}`, send)).albums;
	if (!album) throw new Error('Not in the catalogue any more.');
	return album;
};
export const searchMusic = (query: string, send = defaultSend) => read<MusicHits>(`search?limit=20&q=${encodeURIComponent(query)}`, send);
export const fetchArtist = (mbid: string, send = defaultSend) => read<{ artist: { mbid: string; name: string }; albums: MusicAlbum[] }>(`artist?mbid=${encodeURIComponent(mbid)}`, send);
export const fetchPopular = async (mbid: string, send = defaultSend) => (await read<{ items: MusicTrackRow[] }>(`popular?limit=10&artistMbid=${encodeURIComponent(mbid)}`, send)).items;

/** No track can play: the login itself was refused. */
export class LoginRefused extends Error {}
/** Real-Debrid is limiting the account: the next track would be refused too. */
export class RateLimited extends Error {}
const LIMITED = 'Real-Debrid is limiting your account right now. Wait a minute and try again.';

/**
 * A track's stream. Real-Debrid is asked from this device first, as for a film; only when it no longer opens the
 * catalogue's link does DMM add the album for a moment and find another (and mend the catalogue), as DMM web does.
 */
export async function trackUrl(track: MusicTrack, { token, still }: Omit<MusicLogin, 'account'>, send = defaultSend): Promise<string> {
	if (track.link) {
		try {
			const { download } = await providerCall.rd<{ download?: string }>(token, 'unrestrict/link', { link: track.link });
			if (download) return download;
		} catch (error) {
			const status = error instanceof ProviderApiError ? error.status : undefined;
			if (status === 401) throw new LoginRefused('Real-Debrid refused your login. Log in again.');
			if (status === 403) throw new LoginRefused(RD_REFUSED);
			if (status === 429) throw new RateLimited(LIMITED);
		}
	}
	const response = await whileSame(still, send)(`${DMM_ORIGIN}/api/music/unrestrict`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link: track.link, hash: track.hash, fileId: track.fileId, accessToken: token }) });
	const body = (await response.json().catch(() => null)) as { streamUrl?: string; error?: string } | null;
	if (response.status === 401) throw new LoginRefused(body?.error || 'Real-Debrid refused your login. Log in again.');
	if (response.status === 429) throw new RateLimited(body?.error || LIMITED);
	if (!response.ok || !body?.streamUrl) throw new Error(body?.error || 'This track could not start. Try again in a while.');
	return body.streamUrl;
}

export interface TrackRef {
	hash: string;
	fileId: number;
	mbid: string;
}
export interface MusicShelf {
	albums: { mbid: string; savedAt: string; album: MusicAlbumSummary | null }[];
	artists: { artistMbid: string; name: string | null; followedAt: string }[];
	playlists: MusicPlaylistSummary[];
}
export type PlaylistEntry = MusicTrackRow & TrackRef & { id: string };
export type PlaylistDetail = MusicPlaylistSummary & { tracks: PlaylistEntry[] };
export type LikedPage = { items: (MusicTrackRow & TrackRef)[]; total: number; hasMore: boolean };
export interface MusicLogin {
	token: string;
	/** Which account it is: another one's library must not show. */
	account: string;
	/** Whether it is still the login signed in, on the same DMM server: it goes nowhere after that. */
	still?: () => boolean;
}
const EMPTY: MusicShelf = { albums: [], artists: [], playlists: [] };
const EXPIRY_MARGIN_MS = 60_000;

/** The Real-Debrid account's music library at DMM. Its session is kept in memory only. */
export class MusicAccount {
	shelf: MusicShelf = EMPTY;
	liked: ReadonlySet<string> = new Set();
	ready = false;
	/** Why there is no library. */
	error = '';
	private session: { token: string; exp: number; account: string; origin: string } | null = null;
	private minting: Promise<string> | null = null;
	private opening: Promise<void> | null = null;
	private era = 0;
	private version = 0;
	private readonly listeners = new Set<() => void>();

	constructor(private readonly login: () => Promise<MusicLogin>, private readonly send: MusicSend = defaultSend, private readonly now: () => number = Date.now) {}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};
	getVersion = (): number => this.version;
	private changed(): void {
		this.version++;
		this.listeners.forEach((listener) => listener());
	}

	/** Signed out, or into another account. */
	reset(): void {
		this.era++;
		this.session = this.minting = this.opening = null;
		this.shelf = EMPTY;
		this.liked = new Set();
		this.ready = false;
		this.error = '';
		this.changed();
	}

	private async mint(): Promise<string> {
		const era = this.era;
		const { token: accessToken, account, still } = await this.login();
		const origin = DMM_ORIGIN;
		const response = await whileSame(still, this.send)(`${DMM_ORIGIN}/api/music/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accessToken }) });
		const body = (await response.json().catch(() => null)) as { token?: string; exp?: number; error?: string } | null;
		if (!response.ok || !body?.token) throw new Error(body?.error || `Your music library could not sign in (${response.status}).`);
		if (era !== this.era) throw new Error('Signed out');
		if (origin !== DMM_ORIGIN) throw new LoginChanged();
		this.session = { token: body.token, exp: body.exp ?? 0, account, origin };
		return body.token;
	}
	private token(): Promise<string> {
		if (this.session?.origin === DMM_ORIGIN && this.session.exp > this.now() + EXPIRY_MARGIN_MS) return Promise.resolve(this.session.token);
		const minting = (this.minting ??= this.mint().finally(() => {
			if (this.minting === minting) this.minting = null;
		}));
		return minting;
	}

	/** Asks /api/music/me; a refused session is renewed once. */
	async me<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
		const ask = (token: string) => this.send(`${DMM_ORIGIN}/api/music/me/${path}`, { method, headers: { 'content-type': 'application/json', 'x-dmm-music-token': token }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
		const era = this.era;
		const token = await this.token();
		if (era !== this.era) throw new LoginChanged();
		let response = await ask(token);
		if (response.status === 401) {
			// What was asked is the last account's, not the one signed in since.
			if (era !== this.era) throw new LoginChanged();
			if (this.session?.token === token) this.session = null;
			const renewed = await this.token();
			if (era !== this.era) throw new LoginChanged();
			response = await ask(renewed);
		}
		if (!response.ok) throw new Error(((await response.json().catch(() => null)) as { error?: string } | null)?.error || `DMM answered ${response.status}.`);
		return (response.status === 204 ? undefined : await response.json()) as T;
	}

	/** Loads the library once; again after a failure, or with `fresh`. */
	open(fresh = false): Promise<void> {
		if (fresh || (this.error && !this.opening)) this.opening = null;
		this.opening ??= (async () => {
			const era = this.era;
			try {
				const [shelf, likes] = await Promise.all([this.me<MusicShelf>('library'), this.me<{ ids: string[] }>('likes?ids=1')]);
				if (era !== this.era) return;
				this.shelf = shelf;
				this.liked = new Set(likes.ids);
				this.ready = true;
				this.error = '';
			} catch (error) {
				if (era !== this.era) return;
				this.error = error instanceof Error ? error.message : String(error);
				this.opening = null;
			}
			this.changed();
		})();
		return this.opening;
	}

	/** Shows a change at once and puts it back when DMM refuses it. */
	private async change(apply: () => void, revert: () => void, path: string, method: string, body?: unknown): Promise<void> {
		const era = this.era;
		apply();
		this.changed();
		try {
			await this.me(path, method, body);
		} catch (error) {
			if (era === this.era) {
				revert();
				this.changed();
			}
			throw error;
		}
	}

	like(ref: TrackRef, on: boolean): Promise<void> {
		const id = `${ref.hash}-${ref.fileId}`;
		const set = (liked: boolean) => {
			const next = new Set(this.liked);
			if (liked) next.add(id);
			else next.delete(id);
			this.liked = next;
		};
		return this.change(() => set(on), () => set(!on), 'likes', on ? 'PUT' : 'DELETE', { hash: ref.hash, fileId: ref.fileId, mbid: ref.mbid });
	}

	isSaved = (mbid: string): boolean => this.shelf.albums.some((row) => row.mbid === mbid);
	isFollowed = (mbid: string): boolean => this.shelf.artists.some((row) => row.artistMbid === mbid);

	save(album: MusicAlbumSummary, on: boolean): Promise<void> {
		const { hash, mbid, artistMbid, artist, album: name, year, coverUrl, trackCount } = album;
		const row = this.shelf.albums.find((each) => each.mbid === mbid) ?? { mbid, savedAt: new Date(this.now()).toISOString(), album: { hash, mbid, artistMbid, artist, album: name, year, coverUrl, trackCount } };
		const set = (saved: boolean) => {
			const rest = this.shelf.albums.filter((each) => each.mbid !== mbid);
			this.shelf = { ...this.shelf, albums: saved ? [row, ...rest] : rest };
		};
		return this.change(() => set(on), () => set(!on), `albums/${encodeURIComponent(mbid)}`, on ? 'PUT' : 'DELETE');
	}
	follow(mbid: string, name: string, on: boolean): Promise<void> {
		const row = this.shelf.artists.find((each) => each.artistMbid === mbid) ?? { artistMbid: mbid, name, followedAt: new Date(this.now()).toISOString() };
		const set = (followed: boolean) => {
			const rest = this.shelf.artists.filter((each) => each.artistMbid !== mbid);
			this.shelf = { ...this.shelf, artists: followed ? [row, ...rest] : rest };
		};
		return this.change(() => set(on), () => set(!on), `artists/${encodeURIComponent(mbid)}`, on ? 'PUT' : 'DELETE');
	}

	private setPlaylists(change: (playlists: MusicPlaylistSummary[]) => MusicPlaylistSummary[]): void {
		this.shelf = { ...this.shelf, playlists: change(this.shelf.playlists) };
		this.changed();
	}
	private patchPlaylist = (id: string, change: Partial<MusicPlaylistSummary>) => this.setPlaylists((all) => all.map((each) => (each.id === id ? { ...each, ...change } : each)));

	/** Named as DMM web names one, until it is renamed. */
	async createPlaylist(): Promise<MusicPlaylistSummary> {
		const created = await this.me<MusicPlaylistSummary>('playlists', 'POST', { name: `My Playlist #${this.shelf.playlists.length + 1}` });
		this.setPlaylists((all) => [created, ...all]);
		return created;
	}
	playlist = (id: string) => this.me<PlaylistDetail>(`playlists/${encodeURIComponent(id)}`);
	async renamePlaylist(id: string, name: string): Promise<void> {
		this.patchPlaylist(id, await this.me<MusicPlaylistSummary>(`playlists/${encodeURIComponent(id)}`, 'PATCH', { name }));
	}
	async deletePlaylist(id: string): Promise<void> {
		await this.me(`playlists/${encodeURIComponent(id)}`, 'DELETE');
		this.setPlaylists((all) => all.filter((each) => each.id !== id));
	}
	async addToPlaylist(id: string, tracks: TrackRef[]): Promise<void> {
		const { trackCount } = await this.me<{ trackCount: number }>(`playlists/${encodeURIComponent(id)}/tracks`, 'POST', { tracks });
		this.patchPlaylist(id, { trackCount, updatedAt: new Date(this.now()).toISOString() });
	}
	async removeFromPlaylist(id: string, entry: string): Promise<void> {
		await this.me(`playlists/${encodeURIComponent(id)}/tracks`, 'DELETE', { trackIds: [entry] });
		this.setPlaylists((all) => all.map((each) => (each.id === id ? { ...each, trackCount: Math.max(0, each.trackCount - 1) } : each)));
	}
	reorderPlaylist = (id: string, order: string[]) => this.me<void>(`playlists/${encodeURIComponent(id)}/tracks`, 'PUT', { order });
	likedPage = (page: number) => this.me<LikedPage>(`likes?page=${page}&limit=100`);
	recentAlbums = async () => (await this.me<{ items: { album: MusicAlbumSummary | null }[] }>('history?group=album&limit=12')).items.flatMap(({ album }) => album ?? []);
	played = (ref: TrackRef) => this.me<void>('history', 'POST', ref);
	playerState = async () => (await this.me<{ state: unknown }>('state')).state;
	savePlayerState = (state: unknown) => this.me<void>('state', 'PUT', { state });
}
