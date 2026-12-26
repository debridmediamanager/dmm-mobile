import { PROVIDER_META, type LibraryItem, type ProviderId } from './model';
import { addMagnet, deleteLibraryItem, getLibraryDetail, listLibrary, ProviderApiError } from './providerApi';
import type { AddOutcome } from './seasonAdder';

/** How long an add may take to show as ready before it counts as not cached. */
const READY_WITHIN_MS = 12_000;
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
function outcomeOf(error: unknown): AddOutcome {
	if (!(error instanceof ProviderApiError)) throw error;
	const { status = 0, code, reason } = error;
	if (reason === 'DOWNLOAD_NOT_CACHED' || reason === 'notAddTorrent') return 'uncached';
	if (reason !== 'floodDetected' && (status === 429 || status === 451 || status >= 500 || code === 'network' || code === 'timeout')) return 'paused';
	throw error;
}

/** Whether a transfer just added is ready within the time a cached one takes. Asks the provider itself, one request in two seconds on Real-Debrid. */
export async function becomesReady(provider: ProviderId, token: string, id: string, wait: Wait = sleep): Promise<boolean> {
	const every = provider === 'rd' ? 2_000 : 1_000;
	// Premiumize's detail is its whole list anyway, and Offcloud's cannot be read for a single file.
	const look = async () => (provider === 'pm' || provider === 'oc' ? (await listLibrary(provider, token)).find((item) => item.id === id) : await getLibraryDetail(provider, token, id));
	let answered = false;
	let failure: unknown = null;
	for (let waited = 0; waited < READY_WITHIN_MS; waited += every) {
		await wait(every);
		try {
			if ((await look())?.status === 'finished') return true;
			answered = true;
		} catch (error) {
			failure = error;
		}
	}
	if (!answered) throw failure;
	return false;
}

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

/** Two adds of one release would answer for each other: they go one after the other. */
const turns = new Map<string, Promise<unknown>>();

/**
 * Adds a release and keeps it only when it is ready at once: nothing is left downloading. It needs no screen and no
 * library listing of ours, and takes out only a transfer it made itself.
 */
export function cachedAdd({ provider, hash }: Release, token: string, options: CachedAddOptions = {}, wait: Wait = sleep): Promise<AddOutcome> {
	const key = `${provider}:${hash.toLowerCase()}`;
	const turn = (turns.get(key) ?? Promise.resolve()).then(() => tryAdd(provider, token, hash, options, wait));
	const over = turn.then(() => undefined, () => undefined).then(() => void (turns.get(key) === over && turns.delete(key)));
	turns.set(key, over);
	return turn;
}

async function tryAdd(provider: ProviderId, token: string, hash: string, { keep = true, onCached, onMissed }: CachedAddOptions, wait: Wait): Promise<AddOutcome> {
	const made: { id: string | null; ready?: boolean } = { id: null };
	let before = new Set<string>();
	let held: LibraryItem | undefined;
	let kept = false;
	const attempt = async (): Promise<AddOutcome> => {
		try {
			// Real-Debrid makes a new torrent of every add. The others answer with the transfer they have, which is the user's.
			if (provider !== 'rd') {
				const rows = await listLibrary(provider, token);
				held = rows.find((item) => item.hash.toLowerCase() === hash.toLowerCase());
				if (held) return held.status === 'finished' ? 'added' : 'uncached';
				before = new Set(rows.map((item) => item.id));
			}
			await addMagnet(provider, token, hash, undefined, { cachedOnly: provider === 'tb', onAdded: (id, ready) => Object.assign(made, { id, ready }) });
			if (!made.id) throw new ProviderApiError(provider, `${PROVIDER_META[provider].label} named no transfer for the add.`, 'invalid_response');
			return (made.ready ?? (await becomesReady(provider, token, made.id, wait))) ? 'added' : 'uncached';
		} catch (error) {
			return outcomeOf(error);
		}
	};
	const mine = () => made.id !== null && !before.has(made.id);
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
		if (mine() && !kept) await takeOut(provider, token, made.id!, wait);
	}
}
