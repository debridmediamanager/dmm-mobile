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

/**
 * The adds of a service, whichever screen asks: one after another, since it counts all of them together. One run of
 * many at a time, its adds spaced; one that somebody pressed goes next, and the spacing counts from it.
 */
export class AddRuns {
	private readonly active = new Set<ProviderId>();
	private readonly nextAt = new Map<ProviderId, number>();
	private readonly line = new Map<ProviderId, Promise<unknown>>();
	busy(provider: ProviderId): boolean {
		return this.active.has(provider);
	}
	async only<T>(provider: ProviderId, work: () => Promise<T>): Promise<T> {
		if (this.busy(provider)) throw new Error(RUN_BUSY);
		this.active.add(provider);
		try {
			return await work();
		} finally {
			this.active.delete(provider);
		}
	}
	private next<T>(provider: ProviderId, work: () => Promise<T>): Promise<T> {
		const turn = (this.line.get(provider) ?? Promise.resolve()).then(work);
		this.line.set(provider, turn.catch(() => undefined));
		return turn;
	}
	private async timed<T>(provider: ProviderId, add: () => Promise<T>): Promise<T> {
		try {
			return await add();
		} finally {
			this.nextAt.set(provider, Date.now() + spacingFor(provider));
		}
	}
	/** An add somebody pressed. */
	single<T>(provider: ProviderId, add: () => Promise<T>): Promise<T> {
		return this.next(provider, () => this.timed(provider, add));
	}
	/** One add of a run, or null when the run was stopped before it. */
	async paced<T>(provider: ProviderId, signal: AbortSignal, add: () => Promise<T>): Promise<T | null> {
		const due = () => (this.nextAt.get(provider) ?? 0) - Date.now();
		for (;;) {
			await pause(due(), signal);
			// Another add may have gone in between: then it waits again, out of the line.
			const went = await this.next(provider, async () => (signal.aborted || due() > 0 ? null : { answer: await this.timed(provider, add) }));
			if (went) return went.answer;
			if (signal.aborted) return null;
		}
	}
}
export const addRuns = new AddRuns();
