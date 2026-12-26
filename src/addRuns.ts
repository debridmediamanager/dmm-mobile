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

export const RUN_BUSY = 'Another run is still adding releases. Stop it, or let it finish first.';

/** The runs that add many releases, whichever screen started them: one at a time, since a provider counts the adds of all of them together. */
export class AddRuns {
	private active: AbortController | null = null;
	private readonly nextAt = new Map<ProviderId, number>();
	get busy(): boolean {
		return this.active !== null;
	}
	async only<T>(provider: ProviderId, run: AbortController, work: () => Promise<T>): Promise<T> {
		if (this.active) throw new Error(RUN_BUSY);
		this.active = run;
		try {
			await pause((this.nextAt.get(provider) ?? 0) - Date.now(), run.signal);
			return await work();
		} finally {
			this.active = null;
			this.nextAt.set(provider, Date.now() + spacingFor(provider));
		}
	}
}
export const addRuns = new AddRuns();
