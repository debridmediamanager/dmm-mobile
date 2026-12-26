import { useCallback, useRef } from 'react';
import { useApp } from '../AppContext';
import { addRuns } from '../addRuns';
import { reportCached, reportUncached } from '../availabilityReports';
import { cachedAdd, outcomeOf } from '../cachedAdd';
import { PROVIDER_META, type ProviderId } from '../model';
import { programIn } from '../programGuard';
import type { AddOutcome } from '../seasonAdder';
import type { Scope } from '../session';

/** A run's own: its stop, and whether its account is still signed in. */
export interface AddRun {
	signal: AbortSignal;
	still: Scope;
}

/** `cachedAdd` with the login and the library of this app. `keep: false` takes the release out either way (DMM web's Check).
 * What is cached is told to DMM, and what a run missed: a run adds only what is down as cached.
 * It goes in line with every other add on the service, a run's (`run`) spaced; 'paused' is then also a run that was stopped. */
export function useCachedAdd(imdbId: string) {
	const { addMany, providerToken, loginScope, snapshot } = useApp();
	const items = useRef(snapshot.items);
	items.current = snapshot.items;
	return useCallback(async (provider: ProviderId, hash: string, keep = true, run?: AddRun): Promise<AddOutcome> => {
		const find = () => items.current.find((item) => item.provider === provider && item.hash.toLowerCase() === hash.toLowerCase());
		const before = find();
		if (before) return before.status === 'finished' ? 'added' : 'uncached';
		let kept = false;
		// Of the moment it was pressed: its turn may come after another account was signed in.
		const still = loginScope(provider);
		const add = async (): Promise<AddOutcome> => {
			const same = () => still() && (!run || run.still());
			const stay = () => {
				if (!same()) throw new Error(`Your ${PROVIDER_META[provider].label} account or the DMM server changed, so this was not added.`);
			};
			stay();
			const token = await providerToken(provider);
			if (!token) throw new Error(`This needs a ${PROVIDER_META[provider].label} login of your own.`);
			try {
				// A program posing as the release is passed over like one that is not there. Beside a video, only a single add asks (`clearedToAdd`).
				if ((await programIn(provider, token, hash))?.fake) return 'uncached';
			} catch (error) {
				return outcomeOf(error);
			}
			stay();
			return cachedAdd({ provider, hash }, token, {
				keep,
				still: same,
				onCached: (id) => {
					kept = keep;
					return reportCached({ provider, token, hash, id, imdbId, still });
				},
				onMissed: async (id) => {
					if (keep) await reportUncached({ provider, token, hash, id, still });
				},
			});
		};
		try {
			return run ? ((await addRuns.paced(provider, run.signal, add)) ?? 'paused') : await addRuns.single(provider, add);
		} finally {
			// Adds nothing: the library is read again, for what stayed or was listed while it was tried.
			if (kept || find()) await addMany(provider, []);
		}
	}, [addMany, imdbId, providerToken, loginScope]);
}
