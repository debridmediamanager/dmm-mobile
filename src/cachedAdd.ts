import { inTurn, moment, stayedSince, stays } from './addTurns';
import { PROVIDER_META, type LibraryItem, type ProviderId } from './model';
import { addMagnet, deleteLibraryItem, getLibraryDetail, listLibrary, premiumizeTransfers, ProviderApiError, refusesFurtherAdds, tooManyRequests } from './providerApi';
import type { AddOutcome } from './seasonAdder';

/** How long an add may take to show as ready before it counts as not cached. */
const READY_WITHIN_MS = 12_000;
const LOOKS_REFUSED = 6;
const REMOVE_TRIES = 5;
type Wait = (ms: number) => Promise<void>;
const sleep: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export interface Release {
	provider: ProviderId;
	hash: string;
}
export interface CachedAddOptions {
	/** `false` takes it out again either way (DMM web's Check). */
	keep?: boolean;
	/** A release that was cached. One that is only checked is taken out again after it. */
	onCached?: (id: string) => Promise<void>;
	/** One that was not, before it is taken out again; no id where the provider refused it outright. */
	onMissed?: (id: string | null) => Promise<void>;
}

/** What a failed add says of the release. Only the provider's own "not cached" is a miss; a refused login or a spent quota is thrown. */
export function outcomeOf(error: unknown): AddOutcome {
	if (!(error instanceof ProviderApiError)) throw error;
	const { status = 0, code, reason } = error;
	if (reason === 'DOWNLOAD_NOT_CACHED' || reason === 'notAddTorrent') return 'uncached';
	if (tooManyRequests(error) || (reason !== 'floodDetected' && (status === 451 || status >= 500 || code === 'network' || code === 'timeout'))) return 'paused';
	throw error;
}

/**
 * Whether a transfer just added is ready within the time a cached one takes. Asks the provider itself, one request in two
 * seconds on Real-Debrid. Looks that fail are spaced out and decide nothing: the next answer does, and a refusal of the
 * login or a sixth failure in a row is thrown.
 */
export async function becomesReady(provider: ProviderId, token: string, id: string, wait: Wait = sleep): Promise<boolean> {
	const every = provider === 'rd' ? 2_000 : 1_000;
	// Offcloud's detail cannot be read for a single file.
	const look = async () => (provider === 'pm' || provider === 'oc' ? (await listing(provider, token)).find((item) => item.id === id) : await getLibraryDetail(provider, token, id));
	let waited = 0;
	let failures = 0;
	for (;;) {
		const pause = every * 2 ** Math.min(failures, 3);
		await wait(pause);
		waited += pause;
		try {
			if ((await look())?.status === 'finished') return true;
			failures = 0;
			if (waited >= READY_WITHIN_MS) return false;
		} catch (error) {
			if (refusesFurtherAdds(error) || ++failures === LOOKS_REFUSED) throw error;
		}
	}
}
const listing = (provider: ProviderId, token: string) => (provider === 'pm' ? premiumizeTransfers(token) : listLibrary(provider, token));

async function takeOut(provider: ProviderId, token: string, id: string, wait: Wait): Promise<void> {
	for (let tries = 1; ; tries++) {
		try {
			return await deleteLibraryItem(provider, token, id);
		} catch (error) {
			if (error instanceof ProviderApiError && error.status === 404) return;
			if (tries === REMOVE_TRIES) throw new Error(`${PROVIDER_META[provider].label} did not take a release out again that was not to stay. Remove it in your library.`);
			await wait(tries * 2_000);
		}
	}
}

/**
 * Adds a release and keeps it only when it is ready at once: nothing is left downloading. It needs no screen and no
 * library listing of ours, and takes out only a transfer it made itself.
 */
export function cachedAdd({ provider, hash }: Release, token: string, options: CachedAddOptions = {}, wait: Wait = sleep): Promise<AddOutcome> {
	return inTurn(provider, hash, () => tryAdd(provider, token, hash, options, wait));
}

async function tryAdd(provider: ProviderId, token: string, hash: string, { keep = true, onCached, onMissed }: CachedAddOptions, wait: Wait): Promise<AddOutcome> {
	const made: { id: string | null; ready?: boolean } = { id: null };
	let before = new Set<string>();
	const listedAt = moment();
	let held: LibraryItem | undefined;
	let kept = false;
	const attempt = async (): Promise<AddOutcome> => {
		try {
			// Real-Debrid makes a new torrent of every add. The others answer with the transfer they have, which is the user's.
			if (provider !== 'rd') {
				// Premiumize's transfers name no hash; an add it already has is known by its id below.
				const rows = await listing(provider, token);
				held = rows.find((item) => item.hash.toLowerCase() === hash.toLowerCase());
				if (held) return held.status === 'finished' ? 'added' : 'uncached';
				before = new Set(rows.map((item) => item.id));
			}
			await addMagnet(provider, token, hash, undefined, { cachedOnly: provider === 'tb', trial: true, onAdded: (id, ready) => Object.assign(made, { id, ready }) });
			if (!made.id) throw new ProviderApiError(provider, `${PROVIDER_META[provider].label} named no transfer for the add.`, 'invalid_response');
			return (made.ready ?? (await becomesReady(provider, token, made.id, wait))) ? 'added' : 'uncached';
		} catch (error) {
			return outcomeOf(error);
		}
	};
	const mine = () => made.id !== null && !before.has(made.id) && !stayedSince(made.id, listedAt);
	try {
		const outcome = await attempt();
		kept = keep && outcome === 'added';
		if (outcome === 'added' && mine()) {
			const told = onCached?.(made.id!);
			if (!keep) await told;
		}
		if (outcome === 'uncached' && !held && (mine() || !made.id)) await onMissed?.(made.id);
		return outcome;
	} finally {
		if (mine()) await (kept ? stays(made.id!) : takeOut(provider, token, made.id!, wait));
	}
}
