import { becomesReady } from './cachedAdd';
import { isDemoToken } from './demo';
import type { ProviderId } from './model';
import { flattenAdFiles, providerCall } from './providerApi';
import { appTokenHeaders, searchToken } from './searchToken';
import { DMM_ORIGIN } from './tvLink';
import { dmmFetch } from './webStubs/dmmFetch';

/**
 * What an add showed about a release, told to DMM as its own pages do (dmm src/utils/availability.ts), so that the next
 * person sees it. For these three alone: the other services are asked directly. Nothing here fails an add.
 */
const REPORTED: readonly ProviderId[] = ['rd', 'ad', 'dl'];
/** What goes again is told of first, since DMM looks at it on Real-Debrid itself: no longer than this. */
const WITHIN_MS = 5_000;
async function shortly(tell: (signal: AbortSignal) => Promise<void>): Promise<void> {
	const late = new AbortController();
	const over = new Promise<void>((resolve) => late.signal.addEventListener('abort', () => resolve()));
	const timer = setTimeout(() => late.abort(), WITHIN_MS);
	await Promise.race([tell(late.signal).catch(() => undefined), over]).finally(() => clearTimeout(timer));
}

/** Whether the DMM server and the login of an add are still the ones it began with. */
export const sameScope = (sameAccount: () => boolean): (() => boolean) => {
	const origin = DMM_ORIGIN;
	return () => origin === DMM_ORIGIN && sameAccount();
};

export interface AddedRelease {
	provider: ProviderId;
	/** The provider login the add was made with. The demo's goes nowhere. */
	token: string;
	hash: string;
	/** The transfer's library id. */
	id: string;
	imdbId: string;
	/** `sameScope` as of when the add began. The login goes to no other server, and not after its account was left. */
	still: () => boolean;
}
type Post = typeof dmmFetch;
const reported = (provider: ProviderId, token: string): boolean => REPORTED.includes(provider) && !isDemoToken(token);

async function send(post: Post, { still, signal }: { still: () => boolean; signal: AbortSignal }, path: string, body: Record<string, unknown>): Promise<void> {
	if (!still()) return;
	const [dmmProblemKey, solution] = await searchToken.get();
	const headers = { 'content-type': 'application/json', ...(await appTokenHeaders()) };
	if (signal.aborted || !still()) return;
	await post(path, { method: 'POST', signal, headers, body: JSON.stringify({ ...body, dmmProblemKey, solution }) });
}

/** AllDebrid does not answer DMM's servers: the files go along, with the links DMM keeps. */
async function allDebridRecord(token: string, id: string): Promise<Record<string, unknown> | null> {
	type Magnet = { filename?: string; size?: number; statusCode?: number; completionDate?: number };
	const { magnets } = await providerCall.ad<{ magnets?: Magnet | Magnet[] }>(token, 'magnet/status', { id });
	const magnet = Array.isArray(magnets) ? magnets[0] : magnets;
	const listed = await providerCall.ad<{ magnets?: { files?: unknown[] }[] }>(token, 'magnet/files', { 'id[]': id });
	const files = flattenAdFiles(listed.magnets?.[0]?.files ?? []).map((file) => ({ n: file.name, s: file.size, l: file.link ?? '' }));
	if (magnet?.statusCode !== 4 || !files.length) return null;
	return { filename: magnet.filename, size: magnet.size, status: 'Ready', statusCode: 4, completionDate: magnet.completionDate ?? 0, files };
}

export async function reportCached({ provider, token, hash, id, imdbId, still }: AddedRelease, post: Post = dmmFetch): Promise<void> {
	if (!reported(provider, token) || !/^tt\d+$/.test(imdbId)) return;
	const lower = hash.toLowerCase();
	const raw = id.slice(id.indexOf(':') + 1);
	await shortly(async (signal) => {
		const to = { still, signal };
		if (provider === 'rd') return send(post, to, '/api/availability', { rdKey: token, torrentId: raw, imdbId });
		if (provider === 'dl') return send(post, to, '/api/availability/dl', { hash: lower, imdbId });
		const record = await allDebridRecord(token, raw);
		if (record) await send(post, to, '/api/availability/ad', { hash: lower, imdbId, ...record });
	});
}

/** For a release DMM has down as cached; `id` is null where the provider refused it outright. */
export async function reportUncached({ provider, token, hash, id, still }: Omit<AddedRelease, 'id' | 'imdbId'> & { id: string | null }, post: Post = dmmFetch): Promise<void> {
	if (!reported(provider, token)) return;
	const lower = hash.toLowerCase();
	const reason = 'Not instant when added in DMM Mobile';
	await shortly(async (signal) => {
		const to = { still, signal };
		if (provider === 'ad') return send(post, to, '/api/availability/ad', { hash: lower, status: 'Not instant', statusCode: 0, files: [] });
		if (provider === 'dl') return send(post, to, '/api/availability/dl/remove', { hash: lower, reason });
		if (id) return send(post, to, '/api/availability/remove', { hash: lower, reason, rdKey: token, torrentId: id.slice(id.indexOf(':') + 1) });
	});
}

/** After an ordinary add, which stays either way: sees whether it was cached. `marked` is whether DMM said it was. */
export async function reportAdd(release: AddedRelease, ready: boolean | undefined, marked: boolean, post: Post = dmmFetch): Promise<void> {
	if (!reported(release.provider, release.token)) return;
	const cached = ready ?? (await becomesReady(release.provider, release.token, release.id).catch(() => null));
	if (cached) await reportCached(release, post);
	else if (cached === false && marked) await reportUncached(release, post);
}
