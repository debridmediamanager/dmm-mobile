import { addRuns } from './addRuns';
import type { StoredCredential } from './auth';
import { isVideoName } from './core';
import { dmmCall, DmmRefused, http, type Http, whileSame } from './dmmCall';
import type { LibraryFile, LibraryItem, ProviderId } from './model';
import { addMagnet, flattenAdFiles, listLibrary, providerCall } from './providerApi';
import { episodeOf } from './titles';
import { DMM_ORIGIN } from './tvLink';
import { getStremioDetailUrl } from './web/utils/stremioLinks';
import type { PrefName } from './webPrefs';

/**
 * DMM Cast: the Stremio addon DMM hosts per account, and the links cast to it. DMM web's /stremio* pages, its
 * castApiClient files and castFile.ts; the contracts are those of its /api/stremio* routes.
 */
export type CastService = Exclude<ProviderId, 'pt'> | 'en';
export const CAST_SERVICES: readonly { id: CastService; name: string }[] = [
	{ id: 'rd', name: 'Real-Debrid' },
	{ id: 'ad', name: 'AllDebrid' },
	{ id: 'tb', name: 'TorBox' },
	{ id: 'pm', name: 'Premiumize' },
	{ id: 'oc', name: 'Offcloud' },
	{ id: 'dl', name: 'Debrid-Link' },
	{ id: 'en', name: 'Easynews' },
];
export const castName = (service: CastService): string => CAST_SERVICES.find(({ id }) => id === service)!.name;
const api = (service: CastService): string => `/api/stremio${service === 'rd' ? '' : `-${service}`}`;

/** What a call acts with: the provider key, plus the OAuth parts DMM renews a Real-Debrid or Debrid-Link login with. */
export type CastLogin = Pick<StoredCredential, 'token' | 'refresh' | 'clientId' | 'clientSecret' | 'label'> & {
	/** Whether it is still the login signed in, on the same DMM server: it goes nowhere after that. */
	still?: () => boolean;
};
const call = (login: CastLogin) => <T>(path: string, what: string, options: Parameters<typeof dmmCall>[2], fetcher: Http): Promise<T> => dmmCall<T>(path, what, options, whileSame(login.still, fetcher));

export interface CastSettings {
	movieMaxSize: number;
	episodeMaxSize: number;
	otherStreamsLimit: number;
	hideCastOption: boolean;
	/** Left out until it is set once, so a profile keeps what it has. */
	hide4k?: boolean;
}

export function castSettings(service: CastService, prefs: { get(name: PrefName): string; on(name: PrefName): boolean }): CastSettings {
	const hide4k = prefs.get(`hide4k:${service}`);
	return {
		movieMaxSize: Number(prefs.get('movieMaxSize')),
		episodeMaxSize: Number(prefs.get('episodeMaxSize')),
		otherStreamsLimit: Number(prefs.get('otherStreamsLimit')),
		hideCastOption: prefs.on('hideCastOption'),
		...(hide4k === '' ? {} : { hide4k: hide4k === 'true' }),
	};
}

const loginBody = (service: CastService, login: CastLogin): Record<string, string> => {
	if (service === 'rd' && login.clientId && login.clientSecret && login.refresh) return { clientId: login.clientId, clientSecret: login.clientSecret, refreshToken: login.refresh };
	return { apiKey: login.token, ...(service === 'dl' && login.refresh ? { refreshToken: login.refresh } : {}) };
};

/** Creates (or refreshes) the account's cast profile; returns its token, the secret part of the addon's address. */
export async function enrolCast(service: CastService, login: CastLogin, settings: CastSettings, sponsor: string | null, fetcher: Http = http): Promise<string> {
	const saved = await call(login)<{ profile?: { userId?: string } }>(`${api(service)}/cast/saveProfile`, 'Setting up DMM Cast', { method: 'POST', body: { ...loginBody(service, login), ...settings }, sponsor }, fetcher);
	const token = service === 'rd' || service === 'tb' ? (await call(login)<{ id?: string }>(`${api(service)}/id`, 'Setting up DMM Cast', { bearer: login.token }, fetcher)).id : saved.profile?.userId;
	// Five characters are the ids of before 2025, which DMM no longer serves.
	if (typeof token !== 'string' || token.length <= 5) throw new Error('DMM gave no address for this account. Try again in a minute.');
	return token;
}

/** Saves the settings to a profile that exists; one DMM no longer has is created again. Returns its token. */
export async function updateCast(service: CastService, login: CastLogin, token: string, settings: CastSettings, sponsor: string | null, fetcher: Http = http): Promise<string> {
	const who = service === 'rd' || service === 'tb' ? loginBody(service, login) : service === 'ad' ? { castToken: token } : { userId: token };
	try {
		await call(login)(`${api(service)}/cast/updateSizeLimits`, 'Saving the DMM Cast settings', { method: 'POST', body: { ...who, ...settings }, sponsor }, fetcher);
		return token;
	} catch (error) {
		if (!(error instanceof DmmRefused) || error.status === 429) throw error;
		return enrolCast(service, login, settings, sponsor, fetcher);
	}
}

/** The addon's addresses. Each holds the account's token: whoever has one can play from the account. */
export function installLinks(service: CastService, token: string, catalogs = true): { manifest: string; app: string; web: string } {
	const manifest = `${DMM_ORIGIN}${api(service)}/${token}${catalogs ? '' : '/no-catalog'}/manifest.json`;
	return { manifest, app: manifest.replace(/^https?:\/\//, 'stremio://'), web: `https://web.stremio.com/#/addons?addon=${encodeURIComponent(manifest)}` };
}

export interface CastLink {
	/** `tt…` for a film, `tt…:season:episode` for an episode. */
	id: string;
	imdbId: string;
	season?: number;
	episode?: number;
	hash: string;
	name: string;
	/** Megabytes, as DMM stores it. */
	size: number;
	updatedAt: string;
}
export interface CastTitle {
	imdbId: string;
	kind: 'movie' | 'tv';
	links: CastLink[];
}
export const castKey = (link: Pick<CastLink, 'id' | 'hash'>): string => `${link.id}|${link.hash}`;

const fileName = (url: string): string => {
	const last = url.split(/[?#]/, 1)[0].split('/').pop() ?? '';
	try {
		return decodeURIComponent(last);
	} catch {
		return last;
	}
};

export async function fetchCastLinks(service: CastService, login: CastLogin, fetcher: Http = http): Promise<CastTitle[]> {
	const path = `${api(service)}/links`;
	const answer = await call(login)<unknown>(path, 'Reading the cast links', service === 'rd' || service === 'tb' ? { bearer: login.token } : { method: 'POST', body: { apiKey: login.token } }, fetcher);
	const rows = Array.isArray(answer) ? answer : (answer as { links?: unknown }).links;
	const titles = new Map<string, CastTitle>();
	for (const row of (Array.isArray(rows) ? rows : []) as { imdbId?: string; url?: string; hash?: string; size?: number; updatedAt?: string }[]) {
		if (!row.imdbId || !row.hash) continue;
		const [imdbId, season, episode] = row.imdbId.split(':');
		const title = titles.get(imdbId) ?? { imdbId, kind: 'movie', links: [] };
		if (season !== undefined && episode !== undefined) title.kind = 'tv';
		title.links.push({ id: row.imdbId, imdbId, ...(title.kind === 'tv' && season !== undefined ? { season: Number(season), episode: Number(episode) } : {}), hash: row.hash, name: fileName(row.url ?? '') || row.hash, size: Number(row.size) || 0, updatedAt: row.updatedAt ?? '' });
		titles.set(imdbId, title);
	}
	for (const title of titles.values()) title.links.sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0) || a.name.localeCompare(b.name));
	return [...titles.values()].sort((a, b) => newest(b).localeCompare(newest(a)));
}
const newest = (title: CastTitle): string => title.links.reduce((last, link) => (link.updatedAt > last ? link.updatedAt : last), '');

/** Titles and files that hold every typed word; a title whose own name matches keeps all its files. */
export function filterCastLinks(titles: readonly CastTitle[], names: Readonly<Record<string, string>>, typed: string): CastTitle[] {
	const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return [...titles];
	const has = (text: string) => words.every((word) => text.toLowerCase().includes(word));
	return titles.flatMap((title) => {
		if (has(`${names[title.imdbId] ?? ''} ${title.imdbId}`)) return [title];
		const links = title.links.filter((link) => has(`${names[title.imdbId] ?? ''} ${link.name}`));
		return links.length ? [{ ...title, links }] : [];
	});
}

export async function deleteCastLink(service: CastService, login: CastLogin, link: Pick<CastLink, 'id' | 'hash'>, fetcher: Http = http): Promise<void> {
	const key = service === 'rd' ? { token: login.token } : { apiKey: login.token };
	await call(login)(`${api(service)}/deletelink`, 'Deleting the cast link', { method: service === 'rd' ? 'POST' : 'DELETE', body: { ...key, imdbId: link.id, hash: link.hash } }, fetcher);
}

export const openInStremio = (link: Pick<CastLink, 'imdbId' | 'season' | 'episode'>): string => getStremioDetailUrl(link.imdbId, { season: link.season, episode: link.episode });

/** A cast that worked: what to open in Stremio, and what of it did not come along. */
export interface Casted {
	url: string;
	note?: string;
}
/** DMM knows no title for a library item: ask for one and cast again with its IMDb id. */
export class NeedsTitle extends Error {
	constructor(readonly release: string) {
		super('DMM does not know what this is. Pick its title.');
	}
}
const BTIH = /^[a-f0-9]{40}$/i;

/** Whether DMM Cast can take this library item: finished, a torrent with its hash, not the demo library's. */
export const canCastItem = (item: LibraryItem): boolean =>
	!item.demo && item.provider !== 'pt' && item.status === 'finished' && item.kind !== 'usenet' && Boolean(item.hash) && (item.provider === 'tb' || BTIH.test(item.hash));

/** Every video of a library item to Stremio. `identified` marks an id the library's identification gave, not the person. */
export async function castItem(item: LibraryItem, login: CastLogin, title?: { imdbId: string; identified?: boolean }, fetcher: Http = http): Promise<Casted> {
	const service = item.provider as Exclude<ProviderId, 'pt'>;
	const raw = item.id.slice(service.length + 1);
	const query = new URLSearchParams();
	// DMM web numbers a TorBox web download `w<id>`.
	let release = `${service === 'tb' ? raw.replace(/^w:/, 'w') : raw}:${item.hash}`;
	if (service === 'pm' || service === 'oc' || service === 'dl') release = item.hash;
	if (service === 'oc') query.set('requestId', raw);
	// By its id a Debrid-Link listing is free; by hash it may spend one of the day's 50 torrents.
	if (service === 'dl') query.set('torrentId', raw);
	if (title) query.set('imdbId', title.imdbId);
	if (title?.identified) query.set('identified', '1');
	const text = query.toString();
	const answer = await call(login)<{ status?: string; redirectUrl?: string; failedFiles?: unknown[]; torrentInfo?: { filename?: string } }>(`${api(service)}/cast/library/${release}${text ? `?${text}` : ''}`, 'Casting', { bearer: login.token }, fetcher);
	if (answer.status === 'need_imdb_id') throw new NeedsTitle(answer.torrentInfo?.filename || item.filename);
	if (!answer.redirectUrl) throw new Error('Casting did not work. Try again.');
	const missed = answer.failedFiles?.length ?? 0;
	return { url: answer.redirectUrl, ...(missed ? { note: `${missed} ${missed === 1 ? 'file was' : 'files were'} not cast.` } : {}) };
}

/** One file of a Real-Debrid torrent to Stremio, the only provider DMM web casts single files of. */
export async function castFile(release: { imdbId: string; hash: string; fileId: string; kind: 'movie' | 'tv' }, login: CastLogin, fetcher: Http = http): Promise<Casted> {
	const query = new URLSearchParams({ hash: release.hash, fileId: release.fileId, mediaType: release.kind });
	const answer = await call(login)<{ redirectUrl?: string }>(`/api/stremio/cast/${release.imdbId}?${query}`, 'Casting', { bearer: login.token }, fetcher);
	if (!answer.redirectUrl) throw new Error('Casting did not work. Try again.');
	return { url: answer.redirectUrl };
}

/** A search result to cast. A show names its files: ids for Real-Debrid and TorBox, names for AllDebrid. */
export interface CastRelease {
	imdbId: string;
	kind: 'movie' | 'tv';
	hash: string;
	files?: readonly { id: string; name: string }[];
	/** Where a show opens in Stremio; without it the show's first cast episode is not known and season 1 opens. */
	season?: number;
	episode?: number;
}
/** The files a show is cast with, one per episode, the biggest: DMM's cast keeps one per episode, and an Internet Archive release holds each twice. */
export function episodesToCast(files: readonly { fileId: number; filename: string; filesize: number }[] | undefined, season: number): { id: string; name: string }[] {
	const best = new Map<string, { fileId: number; filename: string; filesize: number }>();
	for (const file of files ?? []) {
		const at = isVideoName(file.filename) ? episodeOf(file.filename, season) : null;
		if (!at) continue;
		const key = `${at.season}:${at.episode}`;
		if ((best.get(key)?.filesize ?? -1) < file.filesize) best.set(key, file);
	}
	return [...best.values()].map((file) => ({ id: String(file.fileId), name: file.filename }));
}
type AllDebrid = { list: () => Promise<LibraryItem[]>; add: (hash: string) => Promise<void>; files: (magnetId: number) => Promise<LibraryFile[]> };
const allDebrid = ({ token, still }: CastLogin): AllDebrid => ({
	list: () => listLibrary('ad', token),
	// In line with the other adds of the service: after the one under way, not after a whole run.
	add: (hash) => addRuns.single('ad', () => addMagnet('ad', token, hash, undefined, { still })),
	// Asked for here: the library's own rows keep no links.
	files: async (magnetId) => flattenAdFiles((await providerCall.ad<{ magnets?: { files?: unknown[] }[] }>(token, 'magnet/files', { 'id[]': String(magnetId) })).magnets?.[0]?.files ?? []),
});

const releaseUrl = ({ imdbId, kind, season, episode }: CastRelease): string => (kind === 'movie' ? getStremioDetailUrl(imdbId) : getStremioDetailUrl(imdbId, { season: season ?? 1, episode: episode ?? 1 }));

const batches = <T,>(list: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, index) => list.slice(index * size, (index + 1) * size));

type EpisodesAnswer = { errorEpisodes?: string[]; errorMessage?: string; casted?: number };

/** Casts batches one after another and sums them up: nothing cast is a failure, said with its reason. */
async function castBatches<T>(all: readonly T[], send: (batch: T[]) => Promise<EpisodesAnswer>, before: string[] = []): Promise<string | undefined> {
	const failures = new Set<string>(before);
	let casted = 0;
	for (const batch of batches(all, 5)) {
		try {
			const answer = await send(batch);
			const missed = answer.errorEpisodes ?? [];
			casted += batch.length - missed.length;
			if (answer.errorMessage) failures.add(answer.errorMessage);
			else if (missed.length) failures.add(`Not cast: ${missed[0]}${missed.length > 1 ? ` and ${missed.length - 1} more` : ''}.`);
		} catch (error) {
			failures.add(error instanceof Error ? error.message : String(error));
		}
	}
	const reasons = [...failures].join(' ');
	if (casted <= 0) throw new Error(reasons || 'Nothing was cast.');
	return reasons || undefined;
}

/** A release from search (or an Easynews one through `castEasynews`) to Stremio, by its hash. */
export async function castRelease(service: Exclude<ProviderId, 'pt'>, release: CastRelease, login: CastLogin, fetcher: Http = http, ad: AllDebrid = allDebrid(login), wait: (ms: number) => Promise<unknown> = (ms) => new Promise((done) => setTimeout(done, ms))): Promise<Casted> {
	const { imdbId, kind, hash } = release;
	const done = (note?: string): Casted => ({ url: releaseUrl(release), ...(note ? { note } : {}) });
	const base = `${api(service)}/cast/${kind === 'movie' ? 'movie' : 'series'}/${imdbId}`;
	if (service === 'ad') return done(await castAllDebrid(release, login, base, fetcher, ad, wait));
	if (kind === 'movie') {
		await call(login)(`${base}?hash=${hash}`, 'Casting', { bearer: login.token }, fetcher);
		return done();
	}
	if (service === 'rd' || service === 'tb') {
		if (!release.files?.length) throw new Error('This release lists no episodes to cast.');
		return done(await castBatches(release.files, (batch) => call(login)<EpisodesAnswer>(`${base}?hash=${hash}&${batch.map(({ id }) => `fileIds=${encodeURIComponent(id)}`).join('&')}`, 'Casting', { bearer: login.token }, fetcher)));
	}
	const answer = await call(login)<EpisodesAnswer>(base, 'Casting', { method: 'POST', body: { hash }, bearer: login.token }, fetcher);
	const missed = answer.errorEpisodes ?? [];
	const note = missed.length ? `Not cast: ${missed[0]}${missed.length > 1 ? ` and ${missed.length - 1} more` : ''}.` : undefined;
	if (!answer.casted) throw new Error(note ?? 'Nothing was cast.');
	return done(note);
}

/** The files DMM's play route counts, in its order: another extension here would shift every place after it. */
const AD_VIDEO = /\.(mkv|mp4|avi|mov|wmv|flv|webm|m4v)$/i;
const baseName = (path: string): string => path.split('/').pop() || path;

/**
 * AllDebrid takes uploads from homes only, so the device adds the release and DMM is sent the file's place among
 * its videos sorted by name, which is how DMM's play route finds it again.
 */
async function castAllDebrid({ kind, hash, files }: CastRelease, login: CastLogin, path: string, fetcher: Http, ad: AllDebrid, wait: (ms: number) => Promise<unknown>): Promise<string | undefined> {
	const find = async () => (await ad.list()).find((entry) => entry.hash === hash.toLowerCase());
	let row = await find();
	if (!row) {
		await ad.add(hash);
		row = await find();
	}
	for (let asked = 0; row?.status !== 'finished'; asked++) {
		if (row?.status === 'error') throw new Error(`AllDebrid could not get this release: ${row.serviceStatus}.`);
		if (asked === 60) throw new Error('AllDebrid is still downloading this release. Cast it again once it finishes.');
		await wait(5000);
		row = await find();
	}
	const magnetId = Number(row.id.slice(3));
	const videos = (await ad.files(magnetId)).filter((file) => file.link && AD_VIDEO.test(file.name)).sort((a, b) => baseName(a.name).localeCompare(baseName(b.name)));
	if (!videos.length) throw new Error('This release has no video files.');
	const facts = (file: LibraryFile) => ({ fileIndex: videos.indexOf(file), filename: baseName(file.name), fileSize: Math.round(file.size / 1024 / 1024) });
	const body = { apiKey: login.token, hash, magnetId };
	if (kind === 'movie') {
		const biggest = videos.reduce((best, file) => (file.size > best.size ? file : best));
		await call(login)(path, 'Casting', { method: 'POST', body: { ...body, ...facts(biggest), streamUrl: biggest.link } }, fetcher);
		return undefined;
	}
	const wanted = files?.length ? files.map(({ name }) => videos.find((file) => baseName(file.name).toLowerCase() === baseName(name).toLowerCase())) : videos;
	const found = wanted.filter((file): file is LibraryFile => Boolean(file));
	const lost = wanted.length - found.length;
	return castBatches(
		found,
		(batch) => call(login)<EpisodesAnswer>(path, 'Casting', { method: 'POST', body: { ...body, files: batch.map((file) => { const at = episodeOf(file.name); return { ...facts(file), link: file.link, ...(at ? { season: at.season, episode: at.episode } : {}) }; }) } }, fetcher),
		lost ? [`${lost} ${lost === 1 ? 'file is' : 'files are'} not in AllDebrid's copy.`] : []
	);
}

/** One Easynews search result to Stremio; DMM files an episode under the one its name carries. */
export async function castEasynews(result: { imdbId: string; kind: 'movie' | 'tv'; path: string; size: number }, login: CastLogin, fetcher: Http = http): Promise<Casted> {
	const answer = await call(login)<{ key?: string }>(`${api('en')}/cast/${result.kind === 'movie' ? 'movie' : 'series'}/${result.imdbId}`, 'Casting', { method: 'POST', body: { path: result.path, size: result.size }, bearer: login.token }, fetcher);
	const [imdbId, season, episode] = (answer.key ?? result.imdbId).split(':');
	return { url: getStremioDetailUrl(imdbId, { season, episode }) };
}

/** Easynews has no key: DMM Cast takes its Basic credential, base64 of the UTF-8 `username:password`. */
export function easynewsLogin(username: string, password: string): CastLogin {
	let binary = '';
	for (const byte of new TextEncoder().encode(`${username.trim()}:${password}`)) binary += String.fromCharCode(byte);
	return { token: btoa(binary), label: username.trim() };
}
