import type { ProviderId } from './model';

/**
 * Two adds of one release on a service that answers the second with the first one's transfer: they go one after the
 * other, so that one taken out again is never the other's. `addMagnet` takes a turn for every add of the app. A file
 * names no release until the service answers, so its turn (`EVERY`) is alone on the service.
 */
const turns = new Map<string, Promise<unknown>>();
export const EVERY = '*';
export function inTurn<T>(provider: ProviderId, hash: string, work: () => Promise<T>): Promise<T> {
	const key = `${provider}:${hash.toLowerCase()}`;
	const before = hash === EVERY ? [...turns].flatMap(([other, turn]) => (other.startsWith(`${provider}:`) ? [turn] : [])) : [turns.get(key), turns.get(`${provider}:${EVERY}`)];
	const turn = Promise.all(before).then(work);
	const over: Promise<unknown> = turn.catch(() => undefined).then(() => turns.get(key) === over && turns.delete(key));
	turns.set(key, over);
	return turn;
}

/** Counts up instead of telling the time: two things in one millisecond still have an order. */
let moments = 0;
export const moment = (): number => ++moments;

/** Transfers added to stay (library ids, `ad:123`), until the app deletes them. A listing can be late to show one. */
const stayed = new Map<string, number>();
export const stays = (id: string): void => void stayed.set(id, moment());
/** The add a transfer stays for; 0 for none. */
export const claimOn = (id: string): number => stayed.get(id) ?? 0;
/** Deleted. `claim`: as it was when the delete was sent; one made before its answer came is a newer add with the same id. */
export const gone = (id: string, claim = claimOn(id)): void => void (claimOn(id) === claim && stayed.delete(id));
/** Adds meant to stay that got no clear answer: the service may have taken them. */
const unanswered = new Map<string, number>();
export const unsure = (provider: ProviderId, hash: string): void => void unanswered.set(`${provider}:${hash.toLowerCase()}`, moment());

/**
 * Whether a transfer that a trial just made, and that the library listed at `listedAt` (`moment()` before it was asked
 * for) did not have, may be deleted: nothing else in the app added it to stay. Ask in the release's turn, right before
 * each try of the delete. Real-Debrid gives every add an id of its own.
 */
export const mayTakeOut = (provider: ProviderId, hash: string, id: string, listedAt: number): boolean =>
	provider === 'rd' || (!stayed.has(id) && [hash, EVERY].every((key) => (unanswered.get(`${provider}:${key.toLowerCase()}`) ?? 0) < listedAt));
