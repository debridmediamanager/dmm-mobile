import { becomesReady } from './cachedAdd';
import { isDemoToken } from './demo';
import type { ProviderId } from './model';
import { flattenAdFiles, providerCall } from './providerApi';
import { appTokenHeaders, searchToken } from './searchToken';
import { dmmFetch } from './webStubs/dmmFetch';

/**
 * What an add showed about a release, told to DMM as its own pages do (dmm src/utils/availability.ts), so that the next
 * person sees it. For these three alone: the other services are asked directly. Nothing here fails an add.
 */
const REPORTED: readonly ProviderId[] = ['rd', 'ad', 'dl'];
/** What goes again is told of first, since DMM looks at it on Real-Debrid itself: no longer than this. */
const WITHIN_MS = 5_000;
async function shortly(telling: Promise<void>): Promise<void> {
	let timer: ReturnType<typeof setTimeout>;
	await Promise.race([telling.catch(() => undefined), new Promise<void>((resolve) => (timer = setTimeout(resolve, WITHIN_MS)))]).finally(() => clearTimeout(timer));
}

export interface AddedRelease {
	provider: ProviderId;
	/** The provider login the add was made with. The demo's goes nowhere. */
	token: string;
	hash: string;
	/** The transfer's library id. */
	id: string;
	imdbId: string;
}
type Post = typeof dmmFetch;
const reported = (provider: ProviderId, token: string): boolean => REPORTED.includes(provider) && !isDemoToken(token);

async function send(post: Post, path: string, body: Record<string, unknown>): Promise<void> {
	const [dmmProblemKey, solution] = await searchToken.get();
	await post(path, { method: 'POST', headers: { 'content-type': 'application/json', ...(await appTokenHeaders()) }, body: JSON.stringify({ ...body, dmmProblemKey, solution }) });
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

export async function reportCached({ provider, token, hash, id, imdbId }: AddedRelease, post: Post = dmmFetch): Promise<void> {
	if (!reported(provider, token) || !/^tt\d+$/.test(imdbId)) return;
	const lower = hash.toLowerCase();
	const raw = id.slice(id.indexOf(':') + 1);
	const tell = async () => {
		if (provider === 'rd') return send(post, '/api/availability', { rdKey: token, torrentId: raw, imdbId });
		if (provider === 'dl') return send(post, '/api/availability/dl', { hash: lower, imdbId });
		const record = await allDebridRecord(token, raw);
		if (record) await send(post, '/api/availability/ad', { hash: lower, imdbId, ...record });
	};
	await shortly(tell());
}

/** For a release DMM has down as cached; `id` is null where the provider refused it outright. */
export async function reportUncached({ provider, token, hash, id }: Omit<AddedRelease, 'id' | 'imdbId'> & { id: string | null }, post: Post = dmmFetch): Promise<void> {
	if (!reported(provider, token)) return;
	const lower = hash.toLowerCase();
	const reason = 'Not instant when added in DMM Mobile';
	const telling = provider === 'ad'
		? send(post, '/api/availability/ad', { hash: lower, status: 'Not instant', statusCode: 0, files: [] })
		: provider === 'dl'
			? send(post, '/api/availability/dl/remove', { hash: lower, reason })
			: id
				? send(post, '/api/availability/remove', { hash: lower, reason, rdKey: token, torrentId: id.slice(id.indexOf(':') + 1) })
				: Promise.resolve();
	await shortly(telling);
}

/** After an ordinary add, which stays either way: sees whether it was cached. `marked` is whether DMM said it was. */
export async function reportAdd(release: AddedRelease, ready: boolean | undefined, marked: boolean, post: Post = dmmFetch): Promise<void> {
	if (!reported(release.provider, release.token)) return;
	const cached = ready ?? (await becomesReady(release.provider, release.token, release.id).catch(() => null));
	if (cached) await reportCached(release, post);
	else if (cached === false && marked) await reportUncached(release, post);
}
