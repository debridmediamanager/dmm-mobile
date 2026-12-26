import { useCallback, useRef } from 'react';
import { useApp } from '../AppContext';
import type { ProviderId } from '../model';
import { ProviderApiError } from '../providerApi';
import type { AddOutcome } from '../seasonAdder';

/** How long an add may take to show as ready before it counts as not cached. */
const READY_WITHIN_MS = 12_000;

/** Adds a release and keeps it only when it is ready at once: nothing is left downloading. `keep: false` takes it out either way (DMM web's Check). */
export function useCachedAdd() {
	const { add, addMany, remove, snapshot } = useApp();
	const items = useRef(snapshot.items);
	items.current = snapshot.items;
	return useCallback(async (provider: ProviderId, hash: string, keep = true): Promise<AddOutcome> => {
		const find = () => items.current.find((item) => item.provider === provider && item.hash.toLowerCase() === hash.toLowerCase());
		const before = find();
		if (before) return before.status === 'finished' ? 'added' : 'uncached';
		try {
			// Only these two can be told to refuse what they do not have.
			if (provider === 'tb' || provider === 'ad') {
				const { failed } = await addMany(provider, [{ kind: 'hash', hash }], { cachedOnly: true });
				if (failed.length) return 'uncached';
			} else await add(provider, hash);
		} catch (error) {
			if (provider === 'rd' && error instanceof ProviderApiError && error.status === 451) return 'paused';
			if (error instanceof ProviderApiError && (error.status === 401 || error.status === 403)) throw error;
			return 'uncached';
		}
		let ready = false;
		for (const until = Date.now() + READY_WITHIN_MS; !ready && Date.now() < until; ) {
			ready = find()?.status === 'finished';
			if (!ready) await new Promise((resolve) => setTimeout(resolve, 400));
		}
		const added = find();
		if (added && !(ready && keep)) await remove(provider, added.id);
		return ready ? 'added' : 'uncached';
	}, [add, addMany, remove]);
}
