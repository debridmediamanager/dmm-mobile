import { useCallback, useRef } from 'react';
import { useApp } from '../AppContext';
import { reportCached, reportUncached } from '../availabilityReports';
import { cachedAdd } from '../cachedAdd';
import { PROVIDER_META, type ProviderId } from '../model';
import { programIn } from '../programGuard';
import type { AddOutcome } from '../seasonAdder';

/** `cachedAdd` with the login and the library of this app. `keep: false` takes the release out either way (DMM web's Check).
 * What is cached is told to DMM, and what a run missed: a run adds only what is down as cached. */
export function useCachedAdd(imdbId: string) {
	const { addMany, providerToken, snapshot } = useApp();
	const items = useRef(snapshot.items);
	items.current = snapshot.items;
	return useCallback(async (provider: ProviderId, hash: string, keep = true): Promise<AddOutcome> => {
		const find = () => items.current.find((item) => item.provider === provider && item.hash.toLowerCase() === hash.toLowerCase());
		const before = find();
		if (before) return before.status === 'finished' ? 'added' : 'uncached';
		const token = await providerToken(provider);
		if (!token) throw new Error(`This needs a ${PROVIDER_META[provider].label} login of your own.`);
		// A program posing as the release is passed over like one that is not there. Beside a video, only a single add asks (`clearedToAdd`).
		if ((await programIn(provider, token, hash))?.fake) return 'uncached';
		let kept = false;
		try {
			return await cachedAdd({ provider, hash }, token, {
				keep,
				onCached: (id) => {
					kept = keep;
					return reportCached({ provider, token, hash, id, imdbId });
				},
				onMissed: async (id) => {
					if (keep) await reportUncached({ provider, token, hash, id });
				},
			});
		} finally {
			// Adds nothing: the library is read again, for what stayed or was listed while it was tried.
			if (kept || find()) await addMany(provider, []);
		}
	}, [addMany, imdbId, providerToken]);
}
