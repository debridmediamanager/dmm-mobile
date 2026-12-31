import type {
	LibraryFile,
	LibraryItem,
	ProviderFailure,
	ProviderId,
	ProviderTokens,
} from './model';
import { PROVIDERS } from './model';
import {
	addMagnet,
	addTorrentFile,
	addWebDownload,
	cachedHashes,
	findRealDebridUncached,
	heldLinks,
	ProviderApiError,
	refusesFurtherAdds,
	reinsertItem,
	tooManyRequests,
	type AddOptions,
	type Listing,
	type CacheProbe,
	type ProbeProvider,
	type PickedFile,
	deleteLibraryItem,
	getLibraryDetail,
	listLibrary,
	resolveFile,
	selectRealDebridFiles,
	validateCredential,
} from './providerApi';
import { needsRenewal, parseCredential, renewCredential, serializeCredential, type StoredCredential } from './auth';
import type { CredentialStorage } from './storage';
import type { AddEntry } from './share';
import { browserStateApi, credentialsFromState, identitiesFor, LoginNotAccepted, mergeState, settingsFromState, stateFromApp, type BrowserState, type BrowserStateApi, type SyncIdentity } from './sync';
import { createEasynews } from './easynews';
import { createSavedAccounts, unionStates, type SavedAccount, type SavedAccounts } from './savedAccounts';
import { createSponsor } from './sponsor';
import { SyncLog } from './syncLog';
import { webPrefs } from './webPrefs';
import { loadSettings, saveSetting, type SettingName } from './settings';
import { isDemoToken, withDemo } from './demo';
import { SimklAccount } from './simkl';
import { TraktAccount } from './trakt';
import { addRuns, pause } from './addRuns';
import { moment } from './addTurns';
import { PROVIDER_META } from './model';
import { runBulk, type BulkResult } from './core';
import { DMM_ORIGIN } from './tvLink';

export type { BulkResult };
import { secureCredentialStorage } from './storage';

export interface SessionApi {
	validateCredential: typeof validateCredential;
	listLibrary: typeof listLibrary;
	getLibraryDetail: typeof getLibraryDetail;
	resolveFile: typeof resolveFile;
	addMagnet: typeof addMagnet;
	deleteLibraryItem: typeof deleteLibraryItem;
	selectRealDebridFiles: typeof selectRealDebridFiles;
	renewCredential: typeof renewCredential;
	addTorrentFile: typeof addTorrentFile;
	addWebDownload: typeof addWebDownload;
	reinsertItem: typeof reinsertItem;
	findRealDebridUncached: typeof findRealDebridUncached;
	heldLinks: typeof heldLinks;
	cachedHashes: typeof cachedHashes;
}

export interface AddManyOptions extends AddOptions {
	/** One add of a run: spaced from the last one the service was given. */
	paced?: boolean;
	signal?: AbortSignal;
	/** The logins it is meant for, where something was waited for since it was pressed. */
	still?: Scope;
}
/** Why the entries left when a paced add was stopped are not added. */
export const STOPPED = 'Stopped';
/** A batch leaves a service that limits it alone for this long, and gives up at the next limit after so many. */
const QUIET_MS = 30_000;
const QUIET_TRIES = 3;
/** How old AllDebrid's listing may get: what another device adds meanwhile is not on it. */
const LISTED_FOR_MS = 30_000;

export interface SessionSnapshot {
	connected: Record<ProviderId, boolean>;
	labels: Partial<Record<ProviderId, string>>;
	items: LibraryItem[];
	loading: Record<ProviderId, boolean>;
	failures: ProviderFailure[];
	/** When the oldest connected provider list was fetched, or undefined before any. */
	fetchedAt?: number;
	/** Whether Real-Debrid's uncached rows have been looked up (it takes 100-row pages). */
	rdUncachedChecked: boolean;
	/** No debrid login, but a DMM API key or an Easynews login: everything but the library is open (DMM web's guest mode). */
	guest: boolean;
}

const LATE_LISTING_MS = 4000;
/** A save that did not reach every login is tried again after this long, then after twice as long each time, up to most of a day. */
const RETRY_SAVE_MS = 5 * 60_000;
const RETRY_DOUBLINGS = 8;

// The demo key (src/demo.ts) is answered locally; every other credential reaches its provider.
const defaultApi: SessionApi = withDemo({
	validateCredential,
	listLibrary,
	getLibraryDetail,
	resolveFile,
	addMagnet,
	deleteLibraryItem,
	selectRealDebridFiles,
	renewCredential,
	addTorrentFile,
	addWebDownload,
	reinsertItem,
	findRealDebridUncached,
	heldLinks,
	cachedHashes,
});

const emptySnapshot = (): SessionSnapshot => ({
	connected: { rd: false, ad: false, tb: false, pm: false, oc: false, dl: false, pt: false },
	labels: {},
	items: [],
	loading: { rd: false, ad: false, tb: false, pm: false, oc: false, dl: false, pt: false },
	failures: [],
	rdUncachedChecked: false,
	guest: false,
});

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : 'The provider request failed.';

type Login = ProviderId | 'dmm';
/** Whether work begun under some logins may still go on; more of them can be asked about than it was begun for. */
export type Scope = (...more: Login[]) => boolean;

const leftBehind = (provider: ProviderId, what: string) => `Your ${PROVIDER_META[provider].label} account or the DMM server changed, so ${what} was not added.`;

export class LibrarySession {
	private readonly storage: CredentialStorage;
	private readonly api: SessionApi;
	private readonly tokens: ProviderTokens = {};
	private readonly credentials: Partial<Record<ProviderId, StoredCredential>> = {};
	private readonly renewals = new Map<ProviderId, Promise<void>>();
	private readonly itemsByProvider: Partial<Record<ProviderId, LibraryItem[]>> = {};
	private readonly labels: Partial<Record<ProviderId, string>> = {};
	private readonly failures = new Map<ProviderId, ProviderFailure>();
	private readonly loading = new Set<ProviderId>();
	private readonly generations: Record<ProviderId, number> = {
		rd: 0,
		ad: 0,
		tb: 0,
		pm: 0,
		oc: 0,
		dl: 0,
		pt: 0,
	};
	private readonly controllers = new Map<ProviderId, AbortController>();
	private readonly fetchedAt: Partial<Record<ProviderId, number>> = {};
	private rdUncached: Set<string> | null = null;
	private readonly listeners = new Set<() => void>();
	private readonly connectionOperations: Record<ProviderId, number> = {
		rd: 0,
		ad: 0,
		tb: 0,
		pm: 0,
		oc: 0,
		dl: 0,
		pt: 0,
	};
	private readonly storageTails: Partial<Record<ProviderId, Promise<void>>> = {};

	private readonly sync: BrowserStateApi | null;
	/** The Trakt login, saved across devices with the others (none where nothing syncs: tests, the QA build). */
	readonly trakt: TraktAccount | null;
	/** The Simkl login, this device's own (src/simkl.ts says why it is not saved across devices). */
	readonly simkl: SimklAccount | null;
	/** The sponsorship's DMM API key; none on Apple's platforms (src/sponsor.ios.ts). */
	readonly sponsor: ReturnType<typeof createSponsor>;
	/** The person's Easynews login; none on Apple's platforms (src/easynews.ios.ts). */
	readonly easynews: ReturnType<typeof createEasynews>;
	/** Further accounts of each provider, parked beside the signed-in ones; none on Apple's platforms. */
	readonly accounts: SavedAccounts | null;
	/** Saved state read behind a login just left, whose row the next save does not read: it goes along. */
	private carried: BrowserState = {};
	/** When that was read, by the log. */
	private carriedAt = 0;
	/** The changes made here, and which logins they reached. */
	private readonly log = new SyncLog();
	/** The DMM server the logins were last read from: another one's states are all unread. */
	private server = DMM_ORIGIN;
	/** Counts the times everything was signed out: what DMM answers to a request from before is the last person's. */
	private epoch = 0;
	/** Set while `forgetAll` runs, or a key on its way out would make a guest of whoever just signed out. */
	private leaving = false;
	/** Switches that have parked the account they replace and not taken the next yet: a save now would see one account in both places. */
	private parking = 0;
	/** The save under way: the next waits for it, or the older one could land last. */
	private pushing: Promise<void> = Promise.resolve();
	private pushTimer: ReturnType<typeof setTimeout> | null = null;

	// Only the real providers sync with DMM unless a test or the QA build passes its own.
	constructor(storage: CredentialStorage = secureCredentialStorage, api: SessionApi = defaultApi, sync: BrowserStateApi | null = api === defaultApi ? browserStateApi : null) {
		this.storage = storage;
		this.api = api;
		this.sync = sync;
		// Saved at once after a renewal: Trakt's refresh tokens work once, and another device may be about to renew.
		this.trakt = sync ? new TraktAccount({ pull: () => this.pull(), changed: () => this.schedulePush(0) }) : null;
		this.simkl = sync ? new SimklAccount() : null;
		this.sponsor = sync ? createSponsor((linked) => this.keyChanged(linked)) : null;
		this.easynews = sync ? createEasynews(() => this.keyChanged()) : null;
		this.accounts = sync ? createSavedAccounts() : null;
	}

	/**
	 * What was begun for these logins may finish only while this answers true: not once one of them was disconnected or
	 * became another account, everything was signed out, or another DMM server was chosen. Ask after every wait, before
	 * taking an answer or sending a login.
	 */
	scope(...own: Login[]): Scope {
		const { epoch } = this;
		const server = DMM_ORIGIN;
		const logins = { ...this.generations, dmm: this.sponsor?.logins };
		return (...more) => epoch === this.epoch && server === DMM_ORIGIN && [...own, ...more].every((login) => logins[login] === (login === 'dmm' ? this.sponsor?.logins : this.generations[login]));
	}

	/** The DMM API key or the Easynews login changed: either may be all there is to being signed in. */
	private keyChanged(linked = false): void {
		// The key may be another person's.
		if (linked) void Promise.all([this.log.markUnread(['dmm']), this.log.unsee((account) => account === 'dmm')]).catch(() => undefined);
		const alone = !Object.values(this.tokens).some(Boolean);
		if (alone && !this.isGuest) void this.forgetAll();
		// A DMM key alone brings back what is saved behind it, as a provider login does.
		else if (alone && linked) void this.restoreAfterLogin();
		else this.schedulePush(0);
		this.notify();
	}

	private get isGuest(): boolean {
		return !this.leaving && !Object.values(this.tokens).some(Boolean) && Boolean(this.sponsor?.apiKey || this.easynews?.username);
	}

	/** Signed out of everything: whoever signs in next must not inherit any of these logins. */
	private async forgetAll(): Promise<void> {
		this.leaving = true;
		this.epoch++;
		this.carried = {};
		await Promise.allSettled([this.trakt?.forget(), this.simkl?.disconnect(), this.sponsor?.forget(), this.easynews?.forget(), this.accounts?.forget(), this.log.forget()]);
		this.leaving = false;
		this.notify();
	}

	/** The demo key's library never reaches DMM, Trakt or Simkl. */
	isDemo(provider: ProviderId): boolean {
		return isDemoToken(this.tokens[provider]);
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private notify(): void {
		for (const listener of this.listeners) listener();
	}

	private isCurrentConnection(provider: ProviderId, generation: number, operation: number): boolean {
		return this.generations[provider] === generation && this.connectionOperations[provider] === operation;
	}

	private enqueueStorage(provider: ProviderId, operation: () => Promise<void>): Promise<void> {
		const prior = this.storageTails[provider] ?? Promise.resolve();
		const next = prior.catch(() => undefined).then(operation);
		this.storageTails[provider] = next.catch(() => undefined);
		return next;
	}

	/** Every write but a sign-in's own goes through here: what is kept is the login held once its turn has come, so the last write is always right. */
	private keepLogin(provider: ProviderId): Promise<void> {
		return this.enqueueStorage(provider, () => this.writeLogin(provider));
	}
	private writeLogin(provider: ProviderId): Promise<void> {
		const credential = this.credentials[provider];
		return credential ? this.storage.set(provider, serializeCredential(credential)) : this.storage.remove(provider);
	}

	async loadCredentials(): Promise<void> {
		// Chosen by now, and the one these logins were saved to.
		this.server = DMM_ORIGIN;
		const reads = await Promise.all(
			(Object.keys(this.generations) as ProviderId[]).map(async (provider) => {
				const generation = this.generations[provider];
				const operation = this.connectionOperations[provider];
				return { provider, token: await this.storage.get(provider), generation, operation };
			})
		);
		for (const { provider, token, generation, operation } of reads) {
			if (generation !== this.generations[provider] || operation !== this.connectionOperations[provider]) continue;
			if (!token) continue;
			const credential = parseCredential(token);
			this.credentials[provider] = credential;
			this.tokens[provider] = credential.token;
			if (credential.label) this.labels[provider] = credential.label;
		}
		// Left by an older build beside the demo: nothing on screen would show it syncing.
		if (this.demoAlone()) await this.forgetTrackers().catch(() => undefined);
		this.notify();
		if (!this.sync) return;
		await this.log.load();
		if (!this.allReached()) this.schedulePush();
	}

	/** Signed in to the demo and nothing else: Settings shows no tracker then. */
	private demoAlone(): boolean {
		const tokens = Object.values(this.tokens).filter(Boolean);
		return tokens.length > 0 && tokens.every(isDemoToken);
	}

	private async forgetTrackers(): Promise<void> {
		await Promise.all([this.trakt?.forget(), this.simkl?.disconnect()]);
	}

	snapshot(): SessionSnapshot {
		const snapshot = emptySnapshot();
		for (const provider of Object.keys(this.generations) as ProviderId[]) {
			snapshot.connected[provider] = Boolean(this.tokens[provider]);
			snapshot.loading[provider] = this.loading.has(provider);
			if (this.labels[provider]) snapshot.labels[provider] = this.labels[provider];
		}
		snapshot.items = (Object.values(this.itemsByProvider) as LibraryItem[][]).flat();
		const times = (Object.keys(this.generations) as ProviderId[]).filter((provider) => this.tokens[provider]).map((provider) => this.fetchedAt[provider]);
		if (times.length > 0 && times.every((time) => time !== undefined)) snapshot.fetchedAt = Math.min(...(times as number[]));
		snapshot.failures = [...this.failures.values()];
		snapshot.rdUncachedChecked = this.rdUncached !== null;
		snapshot.guest = this.isGuest;
		return snapshot;
	}

	/** Renews an OAuth access token shortly before it expires; one renewal per provider at a time. */
	private renewIfDue(provider: ProviderId): Promise<void> | null {
		const credential = this.credentials[provider];
		if (!credential || !needsRenewal(credential)) return null;
		const pending = this.renewals.get(provider);
		if (pending) return pending;
		const generation = this.generations[provider];
		const renewal = (async () => {
			const renewed = await this.api.renewCredential(provider, credential);
			// Another sign-in under way is no reason to drop it: it may fail, and a refresh token that works once is used up.
			if (generation !== this.generations[provider]) return;
			const id = renewed.id ?? this.credentials[provider]?.id;
			this.credentials[provider] = id ? { ...renewed, id } : renewed;
			this.tokens[provider] = renewed.token;
			await this.keepLogin(provider);
		})().finally(() => this.renewals.delete(provider));
		this.renewals.set(provider, renewal);
		return renewal;
	}

	/** Synchronous unless a renewal is due, so a disconnect cannot slip in between. */
	private async tokenFor(provider: ProviderId): Promise<string> {
		const renewal = this.renewIfDue(provider);
		if (renewal) await renewal;
		return this.currentToken(provider);
	}

	/** A provider's key for a DMM route that acts on the account with it; null when it is not connected, or is the demo. */
	async providerToken(provider: ProviderId): Promise<string | null> {
		return !this.tokens[provider] || this.isDemo(provider) ? null : this.tokenFor(provider);
	}

	/** Whose account a provider is signed in to, with its key; null as `providerToken`. For what may reach the account only later (`add`). */
	async providerAccount(provider: ProviderId): Promise<{ id: string; token: string } | null> {
		const signedIn = (await this.providerToken(provider)) && this.credentials[provider];
		if (!signedIn) return null;
		// Installs from before accounts were told apart kept no id.
		await this.nameLogin(provider);
		const now = this.credentials[provider];
		return now?.id ? { id: now.id, token: now.token } : null;
	}
	/**
	 * Finds and stores whose login it is, for one from before accounts were told apart. The log knows a login by this
	 * (accountOf), so it is there before the login is first read or saved to: known by another name later, all that was
	 * changed here would count as missed and go over what DMM holds.
	 */
	private async nameLogin(provider: ProviderId): Promise<void> {
		if (!this.credentials[provider] || this.credentials[provider]!.id) return;
		const generation = this.generations[provider];
		const { id } = await this.api.validateCredential(provider, await this.tokenFor(provider));
		if (generation !== this.generations[provider]) throw new Error('The login changed meanwhile.');
		const credential = this.credentials[provider]!;
		if (!id || credential.id) return;
		this.credentials[provider] = { ...credential, id };
		try {
			await this.keepLogin(provider);
		} catch (error) {
			if (this.credentials[provider]?.id === id && generation === this.generations[provider]) this.credentials[provider] = credential;
			throw error;
		}
	}

	private currentToken(provider: ProviderId): string {
		const token = this.tokens[provider];
		if (!token) throw new Error('Connect this provider in Accounts first.');
		return token;
	}

	/** Takes a pasted key or a credential from a device sign-in. */
	/** A sign-in: also brings back the logins and settings saved behind it (DMM's remember across devices). */
	async connect(provider: ProviderId, input: string | StoredCredential): Promise<void> {
		await this.saveLogin(provider, input);
		void this.restoreAfterLogin(provider);
	}

	/**
	 * `still`: calls it off for more than a disconnect or a newer sign-in to this provider. `park` puts the login it
	 * replaces away first, or this one is not taken.
	 */
	private async saveLogin(provider: ProviderId, input: string | StoredCredential, still: Scope = () => true, park?: (check: () => void) => Promise<void>): Promise<void> {
		const credential = typeof input === 'string' ? { token: input.trim() } : { ...input, token: input.token.trim() };
		const generation = this.generations[provider];
		const operation = ++this.connectionOperations[provider];
		const check = () => {
			if (!still() || !this.isCurrentConnection(provider, generation, operation)) throw new Error('Connection was cancelled.');
		};
		const account = await this.api.validateCredential(provider, credential.token);
		check();
		if (account.label) credential.label = account.label;
		if (account.id) credential.id = account.id;
		await park?.(check);
		await this.enqueueStorage(provider, async () => {
			check();
			try {
				await this.storage.set(provider, serializeCredential(credential));
				check();
			} catch (error) {
				await this.writeLogin(provider).catch(() => undefined);
				throw error;
			}
			this.activate(provider, credential);
		});
	}

	private activate(provider: ProviderId, credential: StoredCredential): void {
		this.dropLibrary(provider);
		this.credentials[provider] = credential;
		this.tokens[provider] = credential.token;
		if (credential.label) this.labels[provider] = credential.label;
		if (this.sync && provider !== 'pt') void this.log.markUnread([provider]).catch(() => undefined);
		this.notify();
	}

	/** The account of a provider changes: its rows carry no account, and what is under way for it must not land under the next. */
	private dropLibrary(provider: ProviderId): void {
		this.generations[provider] += 1;
		this.controllers.get(provider)?.abort();
		this.controllers.delete(provider);
		delete this.labels[provider];
		delete this.itemsByProvider[provider];
		delete this.fetchedAt[provider];
		if (provider === 'rd') this.rdUncached = null;
		this.failures.delete(provider);
		this.loading.delete(provider);
	}

	async disconnect(provider: ProviderId): Promise<void> {
		// The demo was never saved: leaving it must not take the service's real login out of the saved state.
		if (this.sync && !this.isDemo(provider)) void this.log.change([provider]).catch(() => undefined);
		this.schedulePush();
		this.connectionOperations[provider] += 1;
		this.dropLibrary(provider);
		delete this.tokens[provider];
		delete this.credentials[provider];
		if (!Object.values(this.tokens).some(Boolean)) void this.forgetAll();
		// The demo left on its own counts for the trackers: Settings shows none beside it, so one still syncing could not be
		// seen or disconnected.
		else if (this.demoAlone()) void this.forgetTrackers().catch(() => undefined);
		this.notify();
		try {
			await this.keepLogin(provider);
		} catch (error) {
			this.failures.set(provider, { provider, message: `Secure credential removal failed: ${messageOf(error)}` });
			this.notify();
			throw error;
		}
	}

	/**
	 * After a sign-in, asks DMM for the state saved behind that login, connects the other
	 * providers it holds and adopts the settings this device has not set, then saves the
	 * merged state back. Failures stay quiet: the sign-in itself already worked.
	 */
	private async restoreAfterLogin(provider?: ProviderId): Promise<void> {
		if (!this.sync) return;
		const [identity] = provider ? identitiesFor({ [provider]: this.credentials[provider] }) : identitiesFor({}, this.sponsor?.apiKey);
		if (!identity) return this.schedulePush();
		const still = this.scope(provider ?? 'dmm');
		try {
			const state = await this.readRow(identity);
			// Signed out again, or in as someone else, while DMM answered.
			if (state && still()) await this.adoptState(state, still);
		} catch {
			// DMM unreachable or the login refused there: nothing to bring back this time.
		}
		this.schedulePush();
	}

	/**
	 * Connects the logins a DMM web state holds that this device lacks and adopts the settings it has not set:
	 * a restore after a sign-in, or a TV linked from a phone (DMM's /tv pairing). Failing logins are skipped.
	 * `still`: from before the state was read, so that a provider disconnected since stays so.
	 */
	async adoptState(state: BrowserState, still: Scope = this.scope()): Promise<ProviderId[]> {
		if (!(await this.adoptInto([this.sponsor, this.easynews, this.accounts, webPrefs], state, still))) return [];
		const restored = credentialsFromState(state);
		const others = (Object.keys(restored) as ProviderId[]).filter((other) => still(other));
		await Promise.all(
			others
				.filter((other) => !this.tokens[other])
				.map(async (other) => {
					const operation = this.connectionOperations[other];
					try {
						const login = await this.renewed(other, restored[other]!);
						// Signed in to by hand meanwhile, or disconnected.
						if (!still(other) || operation !== this.connectionOperations[other]) return;
						await this.saveLogin(other, login, still);
						await this.refreshProvider(other);
					} catch {
						// A saved login that no longer works is left for the user to sign in again.
					}
				})
		);
		// Only beside a login that works: a tracker alone would sync with nothing on screen to show or disconnect it.
		if (this.hasRealLogin && !(await this.adoptInto([this.trakt], state, still))) return [];
		const local = await loadSettings();
		if (!still()) return [];
		const remote = settingsFromState(state);
		for (const name of Object.keys(remote) as SettingName[]) {
			if (!local[name]) await saveSetting(name, remote[name]!);
		}
		return (Object.keys(restored) as ProviderId[]).filter((provider) => Boolean(this.tokens[provider]));
	}

	/** Hands a saved state to what keeps a part of it here. False once the logins it was read with changed: the rest is not handed over. */
	private async adoptInto(keepers: ({ adopt(state: BrowserState): Promise<unknown> } | null)[], state: BrowserState, still: Scope): Promise<boolean> {
		for (const keeper of keepers) {
			if (!still()) return false;
			const key = this.sponsor?.apiKey;
			await keeper?.adopt(state);
			if (this.sponsor?.apiKey !== key) await this.log.markUnread(['dmm']);
		}
		return still();
	}

	/** Saves this device's logins and settings behind every login it holds, a moment after the last change, and again until it reached them all. */
	schedulePush(delayMs = 2000, retries = 0): void {
		if (!this.sync) return;
		if (retries === 0) this.logChange();
		if (this.pushTimer) clearTimeout(this.pushTimer);
		this.pushTimer = setTimeout(() => {
			this.pushTimer = null;
			this.pushing = this.pushing
				.then(() => this.push())
				.then(() => this.allReached(), () => false)
				.then((done) => {
					if (!done && !this.pushTimer) this.schedulePush(RETRY_SAVE_MS * 2 ** Math.min(retries, RETRY_DOUBLINGS), retries + 1);
				});
		}, delayMs);
	}

	/**
	 * The logins DMM may check before it names this library (its library identification), none
	 * where nothing syncs with DMM (the demo key, tests, the QA build). Real-Debrid's late: DMM
	 * checks a login from its own address, and Real-Debrid holds an account to one. The DMM API key's last.
	 */
	titleIdentities(): SyncIdentity[] {
		if (!this.sync) return [];
		const rank = ({ service }: SyncIdentity) => (service === 'dmm' ? 2 : service === 'rd' ? 1 : 0);
		return identitiesFor(this.credentials, this.sponsor?.apiKey).sort((a, b) => rank(a) - rank(b));
	}

	/** The connected providers' keys, renewed when due; without the demo's and without one whose renewal fails. */
	async providerKeys(): Promise<ProviderTokens> {
		const keys: ProviderTokens = {};
		await Promise.all(
			(Object.keys(this.tokens) as ProviderId[])
				.filter((provider) => this.tokens[provider] && !this.isDemo(provider))
				.map(async (provider) => {
					const key = await this.tokenFor(provider).catch(() => null);
					if (key) keys[provider] = key;
				})
		);
		return keys;
	}

	/** Whether anyone is signed in for real, whom a tracker may follow: not the demo key alone. */
	get hasRealLogin(): boolean {
		return Boolean(this.sync) && (Object.keys(this.credentials) as ProviderId[]).some((provider) => !this.isDemo(provider)) || (Boolean(this.sync) && this.isGuest);
	}

	/** The app's logins and settings in DMM web's format, for a DMM page opened in the browser. put.io's stays here, as DMM web's pairing keeps it. */
	async browserState(): Promise<BrowserState> {
		const { pt: _putio, ...credentials } = this.credentials;
		return stateFromApp(credentials, await loadSettings());
	}

	/** One provider's login, renewed if due, for a DMM call that acts with it (DMM Cast). The demo key is none. */
	async login(provider: ProviderId): Promise<StoredCredential> {
		await this.tokenFor(provider);
		if (this.isDemo(provider)) throw new Error('The demo library has no provider login.');
		return { ...this.credentials[provider]!, ...(this.labels[provider] ? { label: this.labels[provider] } : {}) };
	}

	/** Everything DMM web would remember across devices that this device holds: what a TV linked from here is given. */
	async deviceState(): Promise<BrowserState> {
		await Promise.all([webPrefs.load(), this.sponsor?.load(), this.easynews?.load()]);
		// DMM's pairing passes on no put.io login.
		const { pt: _putio, ...credentials } = this.credentials;
		const easynews = this.easynews?.login;
		return { ...webPrefs.state(), ...stateFromApp(credentials, await loadSettings()), ...this.trakt?.state(), ...this.sponsor?.state(), ...(easynews ? { 'en:account': JSON.stringify(easynews) } : {}) };
	}

	/** The Easynews login to cast with: the one signed in here, else the one DMM saved. Null when signed out of it. */
	async easynewsLogin(): Promise<{ username: string; password: string } | null> {
		await this.easynews?.load();
		if (this.easynews && !this.easynews.login) await this.pull().catch(() => null);
		return this.easynews?.login ?? null;
	}

	/** DMM's saved state behind this device's logins, read fresh; null when nothing syncs or nothing is saved. */
	private async pull(): Promise<BrowserState | null> {
		if (!this.sync) return null;
		await this.log.load();
		const [identity] = this.newestFirst(this.titleIdentities());
		if (!identity) return null;
		const still = this.scope(identity.service);
		const state = await this.readRow(identity);
		return state && (await this.adoptInto([webPrefs, this.sponsor, this.easynews, this.accounts], state, still)) ? state : null;
	}

	/** Whose row an identity proves; DMM keeps one per account. */
	private accountOf = ({ service }: SyncIdentity): string => (service === 'dmm' ? service : `${service}:${this.credentials[service]?.id ?? ''}`);

	/** Whether every login holds all that was changed here. */
	private allReached(): boolean {
		return identitiesFor(this.credentials, this.sponsor?.apiKey).every((identity) => !this.log.unread(identity.service) && this.log.seen(this.accountOf(identity)) === this.log.at);
	}

	private newestFirst(identities: SyncIdentity[]): SyncIdentity[] {
		return [...identities].sort((a, b) => this.log.seen(this.accountOf(b)) - this.log.seen(this.accountOf(a)));
	}

	/** What DMM holds behind a login, with the changes made here that it was not reached by. */
	private async readRow(identity: SyncIdentity): Promise<BrowserState | null> {
		if (identity.service !== 'dmm') await this.nameLogin(identity.service);
		const account = this.accountOf(identity);
		const found = await this.sync!.restore(identity);
		await this.log.load();
		return found && this.log.update(found, this.log.seen(account));
	}

	/** Into the log at once, which a restart does not lose: that something is to be saved, and which of Trakt, Easynews and the DMM key was disconnected. */
	private logChange(): void {
		const removed = ([['en', this.easynews], ['trakt', this.trakt], ['dmm', this.sponsor]] as const).filter(([, account]) => account?.removed);
		for (const [, account] of removed) account!.removed = false;
		void this.log.change(removed.map(([login]) => login)).catch(() => undefined);
	}

	/**
	 * What the logins have saved: the first state found, and that of every login not read yet. `accepted` leaves out the
	 * logins DMM refused or could not answer for just now, whose state a save would overwrite unread.
	 * Fails once one of them changed: its state is not this device's to take any more, nor the others' to be sent.
	 */
	private async readSaved(identities: SyncIdentity[], still: Scope): Promise<{ state: BrowserState | null; accepted: SyncIdentity[] }> {
		let state: BrowserState | null = null;
		const accepted: SyncIdentity[] = [];
		if (this.server !== DMM_ORIGIN) {
			this.server = DMM_ORIGIN;
			await Promise.all([this.log.markUnread(identities.map(({ service }) => service)), this.log.unsee(() => true)]);
		}
		const services = identities.map(({ service }) => service);
		const check = () => {
			if (!still(...services)) throw new Error('The logins changed meanwhile.');
		};
		let failure: unknown;
		for (const identity of this.newestFirst(identities)) {
			check();
			try {
				if (identity.service !== 'dmm') await this.nameLogin(identity.service);
				if (!state || this.log.unread(identity.service)) {
					const found = await this.readRow(identity);
					if (found) state = unionStates(found, state ?? {});
				}
				accepted.push(identity);
			} catch (error) {
				failure = error;
			}
		}
		check();
		if (accepted.length === 0) throw failure;
		return { state, accepted };
	}

	private async renewed(provider: ProviderId, login: StoredCredential): Promise<StoredCredential> {
		return needsRenewal(login) || !login.token ? this.api.renewCredential(provider, login) : login;
	}

	/** Signs in to another account of a provider, parking the one signed in now. */
	async addAccount(provider: ProviderId, input: string | StoredCredential): Promise<void> {
		await this.replaceLogin(provider, input);
	}

	/** Makes a parked account the signed-in one, parking the current in its place. */
	async switchAccount(provider: ProviderId, id: string): Promise<void> {
		const account = this.accounts?.list(provider).find((entry) => entry.id === id);
		const login = account && credentialsFromState(account.keys)[provider];
		if (!login) throw new Error('That saved account has no login left. Sign in to it again.');
		await this.replaceLogin(provider, login);
	}

	/** The parked accounts of a provider, without the one signed in, which another device may have parked. */
	savedAccounts(provider: ProviderId): SavedAccount[] {
		return (this.accounts?.list(provider) ?? []).filter((account) => account.id !== this.credentials[provider]?.id);
	}

	async forgetAccount(provider: ProviderId, id: string): Promise<void> {
		await this.accounts?.remove(provider, id);
		this.schedulePush();
	}

	private async replaceLogin(provider: ProviderId, input: string | StoredCredential): Promise<void> {
		// Not bumped yet: a renewal under way still belongs to this login. Disconnecting, or another switch, calls this one off, as does signing out of everything.
		const still = this.scope();
		const [generation, operation] = [this.generations[provider], this.connectionOperations[provider]];
		const stillWanted = () => {
			if (!still() || !this.isCurrentConnection(provider, generation, operation)) throw new Error('Connection was cancelled.');
		};
		let current: { id: string; label: string } | undefined;
		if (this.accounts && this.tokens[provider] && !this.isDemo(provider)) {
			// A renewal under way may hand out a new refresh token, and the old one would be parked dead.
			await this.renewIfDue(provider)?.catch(() => undefined);
			stillWanted();
			const signedIn = this.credentials[provider]!;
			// Installs from before accounts were told apart kept no id.
			const { id, label } = signedIn.id ? signedIn : await this.api.validateCredential(provider, signedIn.token).catch(() => ({ id: undefined, label: undefined }));
			// Parked without knowing whose it is, it could overwrite another account; DMM web refuses too.
			if (!id) throw new Error('Could not tell which account is signed in now. Disconnect it first.');
			// What is saved behind the current account goes along to the next one's row.
			const state = await this.readSaved(identitiesFor(this.credentials, this.sponsor?.apiKey), still).then((read) => read.state, () => null);
			stillWanted();
			this.carried = unionStates(this.log.update(this.carried, this.carriedAt), state ?? {});
			this.carriedAt = this.log.at;
			current = { id, label: (label ?? id).split('@')[0] };
		}
		const login = typeof input === 'string' ? input : await this.renewed(provider, input);
		stillWanted();
		let parking: number | undefined;
		try {
			await this.saveLogin(provider, login, still, async (check) => {
				if (!current) return;
				await this.renewIfDue(provider)?.catch(() => undefined);
				check();
				parking = this.connectionOperations[provider];
				this.parking++;
				await this.accounts!.park(provider, { ...current, keys: stateFromApp({ [provider]: this.credentials[provider] }, {}), savedAt: Date.now() });
			});
		} catch (error) {
			// A switch that failed or was called off leaves nobody parked, unless a newer one is parking the same account.
			if (current && parking !== undefined && (parking === this.connectionOperations[provider] || !this.tokens[provider])) await this.accounts?.remove(provider, current.id).catch(() => undefined);
			throw error;
		} finally {
			if (parking !== undefined) this.parking--;
		}
		const id = this.credentials[provider]?.id;
		// Only its place in the list: what could not be written now is with the next change.
		if (id) await this.accounts?.remove(provider, id).catch(() => undefined);
		void this.restoreAfterLogin(provider);
	}

	private async push(): Promise<void> {
		const identities = identitiesFor(this.credentials, this.sponsor?.apiKey);
		if (!this.sync || identities.length === 0) return;
		await this.log.load();
		const { carried, carriedAt, epoch } = this;
		const readAt = this.log.at;
		const server = DMM_ORIGIN;
		const still = this.scope(...PROVIDERS, 'dmm');
		// Read fresh each time: another device may have saved since, and a cached copy would erase its changes.
		const { state: saved, accepted } = await this.readSaved(identities, still);
		const remote = unionStates(this.log.update(carried, carriedAt), saved ?? {});
		// A Trakt login renewed or signed in elsewhere since is newer than ours: ours may be dead already.
		if (!(await this.adoptInto([this.trakt, webPrefs, this.easynews, this.accounts], remote, still))) return this.schedulePush();
		await this.sponsor?.load();
		for (const provider of Object.keys(this.credentials) as ProviderId[]) {
			if (this.parking) return this.schedulePush();
			await this.accounts?.remove(provider, this.credentials[provider]?.id ?? '');
		}
		const settings = await loadSettings();
		// Signed out, in elsewhere or renewed meanwhile: this save would carry the wrong logins. No wait from here to the request.
		if (!still() || this.parking || JSON.stringify(identities) !== JSON.stringify(identitiesFor(this.credentials, this.sponsor?.apiKey))) return this.schedulePush();
		const now = this.log.begin();
		const prefs = webPrefs.pending();
		const prefsAt = webPrefs.version;
		const easynews = this.easynews?.state() ?? {};
		const parked = this.accounts?.pending() ?? {};
		const merged = mergeState(this.log.update(remote, readAt), { ...stateFromApp(this.credentials, settings), ...prefs, ...this.trakt?.state(), ...this.sponsor?.state(), ...easynews }, []);
		const state = this.accounts?.apply(merged) ?? merged;
		const reached = await this.sync.save(accepted, state);
		if (!still()) {
			// Signed out of everything: what it saved is not the next person's to save. Else all of it is still to be said, to the logins and the server of now.
			if (epoch === this.epoch) this.schedulePush();
			else if (server === DMM_ORIGIN) await webPrefs.saved(prefsAt);
			return;
		}
		// DMM says how many it saved, not which: with one missing, any of them may be.
		const saves = typeof reached === 'number' && reached < accepted.length ? [] : accepted;
		const missing = identities.filter((identity) => !saves.includes(identity)).map(({ service }) => service);
		// None of those saved was known to hold what the missing ones do: theirs is still to be read.
		const unread = saves.every(({ service }) => this.log.unread(service)) ? missing : missing.filter(this.log.unread);
		if (this.carried === carried) this.carried = {};
		await Promise.all([this.log.saved(now, state, saves.map(this.accountOf), unread), webPrefs.saved(prefsAt), this.accounts?.saved(state, parked), this.easynews?.saved(easynews)]);
	}

	async refreshProvider(provider: ProviderId): Promise<void> {
		if (!this.tokens[provider]) return;
		try {
			const renewal = this.renewIfDue(provider);
			if (renewal) await renewal;
		} catch (error) {
			this.failures.set(provider, { provider, message: messageOf(error) });
			this.notify();
			return;
		}
		const token = this.tokens[provider];
		if (!token) return;
		const generation = this.generations[provider];
		this.controllers.get(provider)?.abort();
		const controller = new AbortController();
		this.controllers.set(provider, controller);
		this.loading.add(provider);
		this.failures.delete(provider);
		this.notify();
		const isCurrent = () =>
			generation === this.generations[provider] &&
			this.tokens[provider] === token &&
			this.controllers.get(provider) === controller;
		try {
			const items = await this.api.listLibrary(provider, token, controller.signal);
			if (!isCurrent()) return;
			this.itemsByProvider[provider] = provider === 'rd' ? this.markRdUncached(items) : items;
			this.fetchedAt[provider] = Date.now();
			this.notify();
		} catch (error) {
			if (!isCurrent()) return;
			if (controller.signal.aborted) return;
			this.failures.set(provider, { provider, message: messageOf(error) });
			this.notify();
		} finally {
			if (this.controllers.get(provider) === controller) {
				this.controllers.delete(provider);
				this.loading.delete(provider);
				this.notify();
			}
		}
	}

	async refreshAll(): Promise<void> {
		await Promise.all(
			(Object.keys(this.generations) as ProviderId[])
				.filter((provider) => Boolean(this.tokens[provider]))
				.map((provider) => this.refreshProvider(provider))
		);
	}

	async detail(provider: ProviderId, itemId: string): Promise<LibraryItem> {
		const renewal = this.renewIfDue(provider);
		if (renewal) await renewal;
		const token = this.currentToken(provider);
		const generation = this.generations[provider];
		const item = await this.api.getLibraryDetail(provider, token, itemId);
		if (generation !== this.generations[provider] || this.tokens[provider] !== token) {
			throw new Error('Connection changed while loading this item.');
		}
		if (this.tokens[provider]) {
			const current = this.itemsByProvider[provider] ?? [];
			this.itemsByProvider[provider] = current.map((entry) => entry.id === item.id ? item : entry);
			this.notify();
		}
		return item;
	}

	async openFile(provider: ProviderId, item: LibraryItem, fileId: string): Promise<string> {
		const renewal = this.renewIfDue(provider);
		if (renewal) await renewal;
		const token = this.currentToken(provider);
		const generation = this.generations[provider];
		const url = await this.api.resolveFile(provider, token, item, fileId);
		if (generation !== this.generations[provider] || this.tokens[provider] !== token) {
			throw new Error('Connection changed while opening this file.');
		}
		return url;
	}

	/** A provider login for a DMM route that acts with it. None goes out for the demo key, or where nothing syncs with DMM. */
	async loginForDmm(provider: ProviderId): Promise<StoredCredential> {
		await this.tokenFor(provider);
		const credential = this.credentials[provider];
		if (!this.sync || !credential || this.isDemo(provider)) throw new Error('This needs a provider login of your own.');
		return credential;
	}

	async heldLinks(item: LibraryItem): Promise<{ name: string; url: string }[]> {
		return this.api.heldLinks(await this.tokenFor(item.provider), item);
	}

	/** Which of these a provider holds; asked in the batches providerApi sends. */
	async cachedHashes(provider: ProbeProvider, hashes: readonly string[], signal?: AbortSignal): Promise<CacheProbe> {
		return this.api.cachedHashes(provider, await this.tokenFor(provider), hashes, signal);
	}

	/** `account`: the only one it is meant for. */
	async add(provider: ProviderId, magnet: string, account?: string): Promise<void> {
		if (account !== undefined && this.credentials[provider]?.id !== account) throw new Error('This was meant for another account. Switch to it first.');
		await this.inLine(provider, (token, still) => this.api.addMagnet(provider, token, magnet, undefined, { still }));
		await this.refreshAfterAdd(provider);
	}

	/** TorBox lists a new torrent a few seconds after accepting it (2026-11-09), so look twice. */
	private async refreshAfterAdd(provider: ProviderId): Promise<void> {
		await this.refreshProvider(provider);
		setTimeout(() => void this.refreshProvider(provider), LATE_LISTING_MS);
	}

	/** An add somebody pressed, after the one under way on the service, and for the account signed in when it was pressed. */
	private inLine<T>(provider: ProviderId, add: (token: string, still: () => boolean) => Promise<T>, still: Scope = this.scope(provider)): Promise<T> {
		return addRuns.single(provider, async () => {
			const token = still(provider) ? await this.tokenFor(provider) : '';
			if (!still(provider)) throw new Error(leftBehind(provider, 'this'));
			return add(token, () => still(provider));
		});
	}

	/**
	 * Magnets, bare hashes and (TorBox) web links, all to the account signed in at the start; the list refreshes once
	 * afterwards. They go one after another in line with every other add of the app on the service, `paced` as a
	 * run's; `signal` stops the rest. What cannot be added is in the result, never thrown.
	 */
	async addMany(provider: ProviderId, entries: readonly AddEntry[], { paced = false, signal = new AbortController().signal, still = this.scope(provider), ...options }: AddManyOptions = {}, onProgress?: (finished: number, total: number) => void): Promise<BulkResult> {
		let refused: unknown = null;
		let quietUntil = 0;
		let limits = 0;
		// AllDebrid needs its library to tell a new magnet from one it had: listed for the batch, not for each, and again before it is old.
		let listing: (Listing & { until: number }) | undefined;
		const listed = (token: string) => () => {
			if (listing && Date.now() < listing.until) return listing;
			const at = moment();
			const items = this.api.listLibrary(provider, token);
			items.catch(() => (listing = undefined));
			return (listing = { at, until: Date.now() + LISTED_FOR_MS, items });
		};
		const addOne = async (entry: AddEntry, onAdded: AddOptions['onAdded']): Promise<void> => {
			if (refused) throw refused;
			if (signal.aborted) throw new Error(STOPPED);
			const token = still(provider) ? await this.tokenFor(provider) : '';
			if (!still(provider)) throw (refused = new Error(leftBehind(provider, 'the rest')));
			if (entry.kind === 'url') {
				if (provider !== 'tb') throw new Error('Only TorBox downloads web links.');
				return this.api.addWebDownload(token, entry.url);
			}
			return this.api.addMagnet(provider, token, entry.kind === 'magnet' ? entry.magnet : entry.hash, undefined, { ...options, still: () => still(provider), onAdded, ...(provider === 'ad' && options.cachedOnly && entries.length > 1 ? { listed: listed(token) } : {}) });
		};
		const work = async (entry: AddEntry): Promise<void> => {
			for (;;) {
				if (refused) throw refused;
				await pause(quietUntil - Date.now(), signal);
				let made = false;
				const add = () => addOne(entry, (id, ready) => {
					made = true;
					options.onAdded?.(id, ready);
				}).then(() => true);
				try {
					if (!(await (paced ? addRuns.paced(provider, signal, add) : addRuns.single(provider, add)))) throw new Error(STOPPED);
					limits = 0;
					return;
				} catch (error) {
					if (refusesFurtherAdds(error)) refused = error;
					// One release has somebody waiting for the answer, and Real-Debrid would hold what it already took twice.
					if (!tooManyRequests(error) || entries.length === 1 || (made && provider === 'rd')) throw error;
					if (Date.now() >= quietUntil) {
						quietUntil = Date.now() + QUIET_MS;
						if (++limits > QUIET_TRIES) refused = error;
					}
					if (refused) throw refused;
				}
			}
		};
		try {
			return await runBulk(
				entries,
				work,
				(entry) => (entry.kind === 'url' ? entry.url : entry.hash),
				onProgress,
				// One in line at a time: an add somebody presses meanwhile goes next.
				1
			);
		} finally {
			await this.refreshAfterAdd(provider);
		}
	}

	async addFile(provider: ProviderId, file: PickedFile, still?: Scope): Promise<void> {
		await this.inLine(provider, (token, same) => this.api.addTorrentFile(provider, token, file, undefined, same), still);
		await this.refreshAfterAdd(provider);
	}

	async reinsert(item: LibraryItem, fileIds?: string[]): Promise<void> {
		await this.api.reinsertItem(await this.tokenFor(item.provider), item, fileIds);
		await this.refreshProvider(item.provider);
	}

	private markRdUncached(items: LibraryItem[]): LibraryItem[] {
		const ids = this.rdUncached;
		return ids ? items.map((item) => (Boolean(item.uncached) === ids.has(item.id) ? item : { ...item, uncached: ids.has(item.id) })) : items;
	}

	/** Looks up which Real-Debrid rows it no longer serves; the list's large pages cannot tell. */
	async checkRdUncached(onProgress?: (done: number, total: number) => void): Promise<void> {
		const generation = this.generations.rd;
		const ids = await this.api.findRealDebridUncached(await this.tokenFor('rd'), onProgress);
		if (generation !== this.generations.rd) return;
		this.rdUncached = ids;
		if (this.itemsByProvider.rd) this.itemsByProvider.rd = this.markRdUncached(this.itemsByProvider.rd);
		this.notify();
	}

	/** Keys for a run over many rows, which are of the accounts signed in as it starts: another one's is refused. */
	private tokensOfNow(): (provider: ProviderId) => Promise<string> {
		const still = this.scope();
		return async (provider) => {
			const token = await this.tokenFor(provider);
			if (!still(provider)) throw new Error('Another account was signed in, so this was left alone.');
			return token;
		};
	}

	/** Deletes or reinserts many rows, then refreshes each touched provider once. */
	async bulk(action: 'delete' | 'reinsert', items: readonly LibraryItem[], onProgress?: (finished: number, total: number) => void): Promise<BulkResult> {
		const token = this.tokensOfNow();
		try {
			return await runBulk(
				items,
				async (item) => {
					const key = await token(item.provider);
					if (action === 'delete') await this.api.deleteLibraryItem(item.provider, key, item.id);
					else await this.api.reinsertItem(key, item);
				},
				(item) => item.title,
				onProgress
			);
		} finally {
			await Promise.all([...new Set(items.map((item) => item.provider))].map((provider) => this.refreshProvider(provider)));
		}
	}

	/**
	 * The Real-Debrid copy that may stay for the whole group: one that already has every file selected in any of them, else
	 * the last one reinserted with all of those. Copies of a pack often hold different episodes; one that cannot tell stops the merge.
	 */
	private async wholeCopy(token: string, group: readonly LibraryItem[]): Promise<LibraryItem> {
		const copies: LibraryItem[] = [];
		for (const copy of group) copies.push(await this.api.getLibraryDetail('rd', token, copy.id));
		const selections = copies.map((copy) => copy.files.filter((file) => file.selected).map((file) => file.id));
		if (copies.some((copy, index) => copy.status !== 'finished' || selections[index].length === 0)) throw new Error('Could not tell which files each copy has, so all were kept.');
		const files = [...new Set(selections.flat())];
		const full = copies.findLastIndex((copy, index) => selections[index].length === files.length && copy.linked);
		if (full >= 0) return group[full];
		const last = group[group.length - 1];
		await this.api.reinsertItem(token, last, files, undefined, true);
		return last;
	}

	/** Same-hash rows into one: a copy is deleted only once the one kept has all of its files. */
	async merge(groups: readonly LibraryItem[][], onProgress?: (finished: number, total: number) => void): Promise<BulkResult> {
		const token = this.tokensOfNow();
		let refused: unknown = null;
		try {
			return await runBulk(
				groups,
				async (group) => {
					let keep = group[group.length - 1];
					if (refused && keep.provider === 'rd') throw refused;
					const key = await token(keep.provider);
					try {
						if (keep.provider === 'rd') keep = await this.wholeCopy(key, group);
						else if (keep.reinsertable) await this.api.reinsertItem(key, keep);
						for (const copy of group.filter((other) => other !== keep)) await this.api.deleteLibraryItem(copy.provider, key, copy.id);
					} catch (error) {
						// Refused for asking too much, or for the login: so would be the groups left.
						if (keep.provider === 'rd' && error instanceof ProviderApiError && (error.status === 429 || error.status === 401 || error.status === 403)) refused = error;
						throw error;
					}
				},
				(group) => group[group.length - 1].title,
				onProgress,
				// Real-Debrid is asked about every copy, one at a time.
				groups.some(([copy]) => copy.provider === 'rd') ? 1 : 4
			);
		} finally {
			await Promise.all([...new Set(groups.map((group) => group[0].provider))].map((provider) => this.refreshProvider(provider)));
		}
	}

	async remove(provider: ProviderId, itemId: string): Promise<void> {
		await this.api.deleteLibraryItem(provider, await this.tokenFor(provider), itemId);
		await this.refreshProvider(provider);
	}

	async selectFiles(item: LibraryItem, files: LibraryFile[]): Promise<void> {
		if (item.provider !== 'rd') throw new Error('File selection is only available for Real-Debrid waiting items.');
		await this.api.selectRealDebridFiles(await this.tokenFor('rd'), item.id, files.map((file) => file.id));
		await this.refreshProvider('rd');
	}
}
