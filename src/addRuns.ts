import type { ProviderId } from './model';

/** Real-Debrid pauses an account after about four adds in three minutes (DMM web's RD_BULK_ADD_SPACING_MS). */
export const RD_SPACING_MS = 60_000;
export const spacingFor = (provider: ProviderId): number => (provider === 'rd' ? RD_SPACING_MS : 1_000);

/** Ends early when the run is stopped. */
export const pause = (ms: number, signal: AbortSignal): Promise<void> =>
	new Promise((resolve) => {
		if (signal.aborted || ms <= 0) return resolve();
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener('abort', done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener('abort', done);
	});

export const RUN_BUSY = 'Another run is still adding releases to this service. Stop it, or let it finish first.';

/** The runs that add many releases, whichever screen started them: one at a time on a service, which counts the adds of all of them together. */
export class AddRuns {
	private readonly active = new Set<ProviderId>();
	private readonly nextAt = new Map<ProviderId, number>();
	busy(provider: ProviderId): boolean {
		return this.active.has(provider);
	}
	async only<T>(provider: ProviderId, run: AbortController, work: () => Promise<T>): Promise<T> {
		if (this.busy(provider)) throw new Error(RUN_BUSY);
		this.active.add(provider);
		try {
			await pause((this.nextAt.get(provider) ?? 0) - Date.now(), run.signal);
			return await work();
		} finally {
			this.active.delete(provider);
			this.nextAt.set(provider, Date.now() + spacingFor(provider));
		}
	}
}
export const addRuns = new AddRuns();
