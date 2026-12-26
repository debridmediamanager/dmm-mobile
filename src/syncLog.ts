import { changeAccount, splitAccounts } from './savedAccounts';
import { secureText } from './storage';
import { LOGIN_KEYS, type BrowserState, type SyncedLogin, type SyncIdentity } from './sync';

/** A value as last known here, null once it was taken out, and when that was. */
interface Entry {
	at: number;
	value: string | null;
}
interface Stored {
	/** Counts the changes and saves of this device. */
	at: number;
	/** By DMM web's key, a parked account by its list's key and its id. */
	entries: Record<string, Entry>;
	/** By login and account: the save it was last reached by, and so what it holds. */
	seen: Record<string, number>;
	/** Services whose login was made here and is in no save yet: what DMM holds behind it is still to be read. */
	unread: Service[];
}
type Service = SyncIdentity['service'];

const secureStore = secureText('dmm.library.sync');
const empty = (): Stored => ({ at: 0, entries: {}, seen: {}, unread: [] });
/** Every login's but Easynews', which goes with a save only when it was made here. */
const OWN_LOGIN_KEYS = new Set(Object.entries(LOGIN_KEYS).flatMap(([login, keys]) => (login === 'en' ? [] : keys)));

/**
 * What changed on this device and in which order. DMM saves behind each login on its own, and not always behind all of
 * them, so what it holds behind one may be older than behind another: whatever is read is first brought up to date with
 * the changes that login was not reached by. The newest entry of a key counts, and taking something out is an entry too.
 */
export class SyncLog {
	private stored = empty();
	private loaded: Promise<void> | null = null;

	constructor(private readonly store = secureStore) {}

	load(): Promise<void> {
		this.loaded ??= this.store
			.read()
			.then((raw) => {
				if (raw) this.stored = JSON.parse(raw) as Stored;
			})
			.catch(() => undefined);
		return this.loaded;
	}

	get at(): number {
		return this.stored.at;
	}
	/** When a login's account was last reached; 0 for one never saved to from here. */
	seen = (account: string): number => this.stored.seen[account] ?? 0;
	unread = (service: Service): boolean => this.stored.unread.includes(service);

	/** `state`, read or known at `since`, with every change made after that. */
	update(state: BrowserState, since: number): BrowserState {
		const next = { ...state };
		for (const [key, { at, value }] of Object.entries(this.stored.entries)) {
			if (at <= since || changeAccount(next, key, value)) continue;
			if (value === null) delete next[key];
			else next[key] = value;
		}
		return next;
	}

	/** Something changed here: every login is to be reached again. `logins` were taken out. */
	async change(logins: SyncedLogin[] = []): Promise<void> {
		await this.load();
		const at = this.stored.at + 1;
		const gone = logins.flatMap((login) => LOGIN_KEYS[login]).map((key) => [key, { at, value: null }] as const);
		await this.keep({ at, entries: { ...this.stored.entries, ...Object.fromEntries(gone) } });
	}

	async markUnread(services: Service[]): Promise<void> {
		await this.load();
		if (!services.every(this.unread)) await this.keep({ unread: [...new Set([...this.stored.unread, ...services])] });
	}

	/** A save begins: what changes from now on is not in it. */
	begin(): number {
		return ++this.stored.at;
	}

	/** The save begun at `at` left `state` behind `accounts`. */
	async saved(at: number, state: BrowserState, accounts: string[], unread: Service[]): Promise<void> {
		const entries = { ...this.stored.entries };
		const known = Object.fromEntries(Object.entries(entries).flatMap(([key, { value }]) => (value === null ? [] : [[key, value]])));
		const values = splitAccounts(state, known);
		for (const key of new Set([...Object.keys(entries), ...Object.keys(values)])) {
			const entry = entries[key];
			const value = values[key] ?? null;
			// The signed-in logins are this device's own and go with every save; only one taken out here is followed, as another device may add it back.
			if (entry ? entry.at < at && entry.value !== value : !OWN_LOGIN_KEYS.has(key)) entries[key] = { at, value };
		}
		await this.keep({ entries, seen: { ...this.stored.seen, ...Object.fromEntries(accounts.map((account) => [account, at])) }, unread });
	}

	/** Another account's login, or another server's rows: nothing is known of what they were reached by. */
	async unsee(which: (account: string) => boolean): Promise<void> {
		await this.load();
		await this.keep({ seen: Object.fromEntries(Object.entries(this.stored.seen).filter(([account]) => !which(account))) });
	}

	/** Signed out of everything: none of it is the next person's. */
	async forget(): Promise<void> {
		await this.load();
		await this.keep(empty());
	}

	private async keep(changed: Partial<Stored>): Promise<void> {
		this.stored = { ...this.stored, ...changed };
		await this.store.write(JSON.stringify(this.stored));
	}
}
