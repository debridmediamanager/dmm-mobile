import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { readValue, type BrowserState } from './sync';

/**
 * The rest of DMM web's Settings (`settings:*`), with its defaults. The player and the Add provider belong to
 * the device and live in settings.ts; these follow the person: whatever was saved last, here or on DMM web, wins.
 */
export const PREFS = {
	defaultTorrentsFilter: '',
	bestMatch: '',
	onlyTrustedTorrents: 'false',
	hideAnime: 'false',
	hideRdBlockedTorrents: 'false',
	tbCacheOnly: 'false',
	defaultResultsTab: 'torrents',
	movieYearFilter: 'off',
	showSeasonFilter: 'false',
	showAudioFlags: 'true',
	showSubtitleFlags: 'false',
	remuxMovieSubtitles: 'false',
	movieMaxSize: '0',
	episodeMaxSize: '0',
	otherStreamsLimit: '5',
	hideCastOption: 'false',
	// Per DMM Cast service; '' = never set, which keeps what that profile already has.
	'hide4k:rd': '',
	'hide4k:ad': '',
	'hide4k:tb': '',
	'hide4k:pm': '',
	'hide4k:oc': '',
	'hide4k:dl': '',
	'hide4k:en': '',
	availabilityCheckLimit: '0',
	includeTrackerStats: 'false',
	enableTorrentio: 'true',
	enableTorrentioTor: 'false',
	enablePeerflix: 'true',
	enablePeerflixTor: 'false',
	enableMediaFusion: 'false',
	enableMediaFusionTor: 'false',
	showMassReportButtons: 'false',
	showCalendarAddButtonsGoogle: 'false',
	showCalendarAddButtonsApple: 'false',
	downloadMagnets: 'false',
} as const;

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
	/** Changed here and not saved at DMM yet: a restore must not undo them, and only these are written there. */
	private changed = new Set<PrefName>();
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
				this.changed = new Set(saved.changed);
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
		this.changed.add(name);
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
		return Object.fromEntries([...this.changed].map((name) => [webKey(name), this.get(name)]));
	}

	/** Every setting that was ever set, for a TV linked from this device. */
	state(): BrowserState {
		return Object.fromEntries(NAMES.flatMap((name) => (this.values[name] === undefined ? [] : [[webKey(name), this.values[name]!]])));
	}

	/** DMM saved `sent`; a setting changed again meanwhile stays pending. */
	async saved(sent: BrowserState): Promise<void> {
		let any = false;
		for (const name of [...this.changed]) if (sent[webKey(name)] === this.get(name)) any = this.changed.delete(name) || any;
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
		return this.store.write(JSON.stringify({ values: this.values, changed: [...this.changed] }));
	}
}

export const webPrefs = new WebPrefs();
