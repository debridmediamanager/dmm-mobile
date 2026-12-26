import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { readValue, type BrowserState } from './sync';
import { PREFS } from './webPrefNames';

export type PrefName = keyof typeof PREFS;
type Values = Partial<Record<PrefName, string>>;
const NAMES = Object.keys(PREFS) as PrefName[];
const webKey = (name: PrefName) => `settings:${name}`;

/** One stored setting: DMM web writes most raw, so `true` and `5` parse as JSON without being strings. */
function readPref(raw: string | undefined): string | null {
	if (raw === undefined) return null;
	if (raw === 'true' || raw === 'false' || raw === '') return raw;
	return readValue(raw) ?? (raw === '""' ? '' : null);
}

export interface PrefStore {
	read(): Promise<string | null>;
	write(text: string): Promise<void>;
}
const STORE_KEY = 'dmm.library.prefs';
const secureStore: PrefStore = {
	read: async () => (Platform.OS === 'web' ? null : SecureStore.getItemAsync(STORE_KEY)),
	write: async (text) => {
		if (Platform.OS !== 'web') await SecureStore.setItemAsync(STORE_KEY, text);
	},
};

export class WebPrefs {
	private values: Values = {};
	/** Changed here, in which version, and not saved at DMM yet: a restore must not undo them, and only these are written there. */
	private changed = new Map<PrefName, number>();
	private loaded: Promise<void> | null = null;
	private readonly listeners = new Set<(here: boolean) => void>();
	version = 0;

	constructor(private readonly store: PrefStore = secureStore) {}

	load(): Promise<void> {
		this.loaded ??= this.store
			.read()
			.then((raw) => {
				if (!raw) return;
				const saved = JSON.parse(raw) as { values: Values; changed: PrefName[] };
				this.values = saved.values;
				this.changed = new Map(saved.changed.map((name) => [name, this.version]));
				this.notify(false);
			})
			// Unreadable: the defaults, until DMM's saved state comes in.
			.catch(() => undefined);
		return this.loaded;
	}

	get = (name: PrefName): string => this.values[name] ?? PREFS[name];
	/** Set by the person, here or on DMM web; otherwise `get` answers the default. */
	isSet = (name: PrefName): boolean => this.values[name] !== undefined;
	on = (name: PrefName): boolean => this.get(name) === 'true';

	async set(name: PrefName, value: string): Promise<void> {
		await this.load();
		this.values = { ...this.values, [name]: value };
		this.changed.set(name, this.version + 1);
		this.notify(true);
		await this.write();
	}

	/** Takes DMM's saved settings, except those changed here since the last save. */
	async adopt(state: BrowserState): Promise<void> {
		await this.load();
		const next: Values = {};
		for (const name of NAMES) {
			const value = this.changed.has(name) ? this.values[name] : (readPref(state[webKey(name)]) ?? undefined);
			if (value !== undefined) next[name] = value;
		}
		if (NAMES.every((name) => next[name] === this.values[name])) return;
		this.values = next;
		this.notify(false);
		await this.write();
	}

	/** What a save across devices carries: only what was changed here. */
	pending(): BrowserState {
		return Object.fromEntries([...this.changed.keys()].map((name) => [webKey(name), this.get(name)]));
	}

	/** Every setting that was ever set, for a TV linked from this device. */
	state(): BrowserState {
		return Object.fromEntries(NAMES.flatMap((name) => (this.values[name] === undefined ? [] : [[webKey(name), this.values[name]!]])));
	}

	/** DMM saved what was `pending` at `version`; a setting changed since stays so, even to the same value: another person may be signed in by now. */
	async saved(version: number): Promise<void> {
		let any = false;
		for (const [name, changed] of [...this.changed]) if (changed <= version) any = this.changed.delete(name) || any;
		if (any) await this.write();
	}

	subscribe = (listener: (here: boolean) => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};
	getVersion = (): number => this.version;

	private notify(here: boolean): void {
		this.version++;
		this.listeners.forEach((listener) => listener(here));
	}

	private write(): Promise<void> {
		return this.store.write(JSON.stringify({ values: this.values, changed: [...this.changed.keys()] }));
	}
}

export const webPrefs = new WebPrefs();
