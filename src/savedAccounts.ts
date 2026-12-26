import { Platform } from 'react-native';
import type { ProviderId } from './model';
import { secureText } from './storage';
import type { BrowserState } from './sync';

/**
 * Further accounts of a provider, parked beside the signed-in one. DMM web's src/utils/savedAccounts.ts, whose synced
 * lists (`dmm:accounts:<provider>`) both sides share: each account is its login keys as DMM web stores them, and the
 * signed-in account is in no list.
 */
export interface SavedAccount {
	id: string;
	label: string;
	/** DMM web's raw strings, so `{ value, expiry }` envelopes go back as they came. */
	keys: Record<string, string>;
	savedAt: number;
}

const PREFIX = 'dmm:accounts:';
const accountsKey = (provider: ProviderId) => `${PREFIX}${provider}`;

/** A list as it stands, entries this app cannot read included; null for something that is no list. */
function readList(raw: string | undefined): unknown[] | null {
	if (raw === undefined) return [];
	try {
		const list = JSON.parse(raw) as unknown;
		return Array.isArray(list) ? list : null;
	} catch {
		return null;
	}
}
const idOf = (entry: unknown): string | undefined => {
	const id = (entry as { id?: unknown } | null)?.id;
	return typeof id === 'string' ? id : undefined;
};
const isAccount = (entry: unknown): entry is SavedAccount => {
	const { keys } = (entry ?? {}) as { keys?: unknown };
	return idOf(entry) !== undefined && Boolean(keys) && typeof keys === 'object';
};

/** Two saved states as one: `newer` wins key by key, and an account either list holds stays. */
export function unionStates(older: BrowserState, newer: BrowserState): BrowserState {
	const union = { ...older, ...newer };
	for (const key of Object.keys(union)) {
		if (!key.startsWith(PREFIX) || !(key in older) || !(key in newer)) continue;
		const [a, b] = [readList(older[key]), readList(newer[key])];
		if (!a || !b) continue;
		const known = new Set(b.map((entry) => idOf(entry) ?? JSON.stringify(entry)));
		union[key] = JSON.stringify([...a.filter((entry) => !known.has(idOf(entry) ?? JSON.stringify(entry))), ...b]);
	}
	return union;
}

/** A state with every parked account on its own, by its list's key and its id. A list this app cannot read says nothing: its `known` accounts stay. */
export function splitAccounts(state: BrowserState, known: BrowserState): BrowserState {
	const split: BrowserState = {};
	for (const [key, value] of Object.entries(state)) {
		if (!key.startsWith(PREFIX)) split[key] = value;
		else if (readList(value)) for (const account of readList(value)!.filter(isAccount)) split[`${key}/${account.id}`] = JSON.stringify(account);
		else for (const entry of Object.keys(known)) if (entry.startsWith(`${key}/`)) split[entry] = known[entry];
	}
	return split;
}

/** Puts an account `splitAccounts` named into `state`, or takes it out (null). False when `entry` is none; a list this app cannot read is left as it is. */
export function changeAccount(state: BrowserState, entry: string, account: string | null): boolean {
	if (!entry.startsWith(PREFIX)) return false;
	const slash = entry.indexOf('/');
	const [key, id] = [entry.slice(0, slash), entry.slice(slash + 1)];
	const list = readList(state[key]);
	if (!list) return true;
	const kept = [...list.filter((other) => idOf(other) !== id), ...(account === null ? [] : [JSON.parse(account) as unknown])];
	if (kept.length) state[key] = JSON.stringify(kept);
	else delete state[key];
	return true;
}

const secureStore = secureText('dmm.library.accounts');

/** Accounts parked (the account) or taken out (null) here since DMM last saved, by provider and account id. */
type Changes = Partial<Record<ProviderId, Record<string, SavedAccount | null>>>;

export class SavedAccounts {
	private lists: BrowserState = {};
	private changes: Changes = {};
	private loaded: Promise<void> | null = null;
	private readonly listeners = new Set<() => void>();
	version = 0;

	constructor(private readonly store = secureStore) {}

	load(): Promise<void> {
		this.loaded ??= this.store
			.read()
			.then((raw) => {
				if (raw) ({ lists: this.lists, changes: this.changes } = JSON.parse(raw) as { lists: BrowserState; changes: Changes });
				this.notify();
			})
			.catch(() => undefined);
		return this.loaded;
	}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};
	getVersion = (): number => this.version;
	private notify(): void {
		this.version++;
		this.listeners.forEach((listener) => listener());
	}
	private async write(): Promise<void> {
		this.notify();
		await this.store.write(JSON.stringify({ lists: this.lists, changes: this.changes }));
	}

	list(provider: ProviderId): SavedAccount[] {
		return (readList(this.apply(this.lists)[accountsKey(provider)]) ?? []).filter(isAccount);
	}

	async park(provider: ProviderId, account: SavedAccount): Promise<void> {
		await this.change(provider, account.id, account);
	}
	async remove(provider: ProviderId, id: string): Promise<void> {
		if (this.list(provider).some((account) => account.id === id)) await this.change(provider, id, null);
	}
	private async change(provider: ProviderId, id: string, account: SavedAccount | null): Promise<void> {
		await this.load();
		this.changes = { ...this.changes, [provider]: { ...this.changes[provider], [id]: account } };
		await this.write();
	}

	/** `state` with what was changed here; a list this app cannot read is left as it is. */
	apply(state: BrowserState): BrowserState {
		const next = { ...state };
		for (const [provider, changes] of Object.entries(this.changes) as [ProviderId, Record<string, SavedAccount | null>][]) {
			const key = accountsKey(provider);
			const list = readList(state[key]);
			if (!list || Object.keys(changes).length === 0) continue;
			const kept = [...list.filter((entry) => !((idOf(entry) ?? '') in changes)), ...Object.values(changes).filter(Boolean)];
			if (kept.length) next[key] = JSON.stringify(kept);
			else delete next[key];
		}
		return next;
	}

	/** Takes the accounts a saved state holds beside those known here. */
	async adopt(state: BrowserState): Promise<void> {
		await this.load();
		await this.keep(unionStates(this.lists, this.only(state)));
	}

	/** What `apply` is about to send, to tell it later from changes made while it was on its way. */
	pending = (): Changes => this.changes;

	/** DMM holds `state` now, with the changes `sent`. */
	async saved(state: BrowserState, sent: Changes): Promise<void> {
		for (const [provider, changes] of Object.entries(sent) as [ProviderId, Record<string, SavedAccount | null>][]) {
			// A list this app cannot read was left as it is, so the change is still to be saved.
			if (!readList(state[accountsKey(provider)])) continue;
			const left = Object.entries(this.changes[provider] ?? {}).filter(([id, account]) => !(id in changes) || changes[id] !== account);
			this.changes = { ...this.changes, [provider]: Object.fromEntries(left) };
		}
		await this.keep(this.only(state));
	}

	private only = (state: BrowserState): BrowserState => Object.fromEntries(Object.entries(state).filter(([key]) => key.startsWith(PREFIX)));
	private async keep(lists: BrowserState): Promise<void> {
		this.lists = lists;
		await this.write();
	}

	/** Signed out of everything: the next person gets none of these. DMM keeps its copy behind the logins that prove it. */
	async forget(): Promise<void> {
		await this.load();
		this.changes = {};
		await this.keep({});
	}
}

/** Not on Apple's platforms, where a list DMM web saved rides along untouched. */
export const createSavedAccounts = (): SavedAccounts | null => (Platform.OS === 'ios' ? null : new SavedAccounts());
