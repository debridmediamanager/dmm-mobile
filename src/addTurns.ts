import type { ProviderId } from './model';

/**
 * Two adds of one release on a service that answers the second with the first one's transfer: they go one after the
 * other, so that one taken out again is never the other's. `addMagnet` takes a turn for every add of the app.
 */
const turns = new Map<string, Promise<unknown>>();
export function inTurn<T>(provider: ProviderId, hash: string, work: () => Promise<T>): Promise<T> {
	const key = `${provider}:${hash.toLowerCase()}`;
	const turn = (turns.get(key) ?? Promise.resolve()).then(work);
	const over: Promise<unknown> = turn.catch(() => undefined).then(() => turns.get(key) === over && turns.delete(key));
	turns.set(key, over);
	return turn;
}

/** Counts up instead of telling the time: two things in one millisecond still have an order. */
let moments = 0;
export const moment = (): number => ++moments;
/** When a transfer last was added to stay. A library listed before that does not show it as the user's. */
const stayed = new Map<string, number>();
export const stays = (id: string): void => void stayed.set(id, moment());
export const stayedSince = (id: string, at: number): boolean => (stayed.get(id) ?? 0) > at;
