import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { File, Paths } from 'expo-file-system';
import type { StoredCredential } from './auth';
import type { LibraryFile, LibraryItem, ProviderId, ProviderTokens } from './model';
import { loadDmmOrigin, onSettingsChange } from './settings';
import { LibrarySession, type AddManyOptions, type BulkResult, type Scope, type SessionSnapshot } from './session';
import type { CacheProbe, PickedFile, ProbeProvider } from './providerApi';
import type { AddEntry } from './share';
import type { BrowserState, SyncIdentity } from './sync';
import { TitleIndex, type CacheStore } from './titleIndex';
import { documentStore } from './playback';
import { simklHttp, type SimklAccount } from './simkl';
import { SIMKL } from './simklSync';
import type { TraktAccount } from './trakt';
import { TrackerSync } from './trackerSync';
import { watched } from './watched';
import { pmHashes } from './pmHashes';
import { typeOverrides } from './typeOverrides';
import { webPrefs } from './webPrefs';
import type { EasynewsAccount } from './easynews';
import type { SavedAccount, SavedAccounts } from './savedAccounts';
import type { SponsorAccount } from './sponsor';
import { LoginChanged } from './dmmCall';
import { PROVIDERS } from './model';

/** Memory between launches; the OS may clear it, which only costs a slower load. */
const cacheStore = (name: string): CacheStore => {
	const cached = (): File => new File(Paths.cache, name);
	return {
		read: async () => {
			const file = cached();
			return file.exists ? file.text() : null;
		},
		write: async (text) => {
			const file = cached();
			if (!file.exists) file.create();
			await file.write(text);
		},
	};
};
const fileCacheStore = cacheStore('titles-v1.json');
pmHashes.store = cacheStore('pm-hashes-v1.json');

interface AppContextValue {
	ready: boolean;
	startupError?: string;
	snapshot: SessionSnapshot;
	connect(provider: ProviderId, credential: string | StoredCredential): Promise<void>;
	disconnect(provider: ProviderId): Promise<void>;
	refreshAll(): Promise<void>;
	detail(provider: ProviderId, itemId: string): Promise<LibraryItem>;
	openFile(provider: ProviderId, item: LibraryItem, fileId: string): Promise<string>;
	/** `account`: fails unless that one is signed in (providerAccount). */
	add(provider: ProviderId, magnet: string, account?: string): Promise<void>;
	remove(provider: ProviderId, itemId: string): Promise<void>;
	selectFiles(item: LibraryItem, files: LibraryFile[]): Promise<void>;
	addMany(provider: ProviderId, entries: readonly AddEntry[], options?: AddManyOptions, onProgress?: (finished: number, total: number) => void): Promise<BulkResult>;
	addFile(provider: ProviderId, file: PickedFile, still?: Scope): Promise<void>;
	reinsert(item: LibraryItem, fileIds?: string[]): Promise<void>;
	bulk(action: 'delete' | 'reinsert', items: readonly LibraryItem[], onProgress?: (finished: number, total: number) => void): Promise<BulkResult>;
	cachedHashes(provider: ProbeProvider, hashes: readonly string[], signal?: AbortSignal): Promise<CacheProbe>;
	/** A login DMM accepts to name releases with; none in the demo. */
	titleIdentity(): SyncIdentity | undefined;
	heldLinks(item: LibraryItem): Promise<{ name: string; url: string }[]>;
	/** A login for a DMM route that acts with it; fails for the demo key and where nothing syncs. */
	loginForDmm(provider: ProviderId): Promise<StoredCredential>;
	/** Merges same-hash rows into one each (sameHashMergeGroups). */
	merge(groups: readonly LibraryItem[][], onProgress?: (finished: number, total: number) => void): Promise<BulkResult>;
	checkRdUncached(onProgress?: (done: number, total: number) => void): Promise<void>;
	retryStartup(): Promise<void>;
	/** Connects the logins a phone handed this TV through DMM's /tv pairing; returns the providers now connected. */
	linkState(state: BrowserState): Promise<ProviderId[]>;
	/** What a DMM page opened in the browser is signed in with (Search). */
	browserState(): Promise<BrowserState>;
	/** This device's logins for a release search: what vouches for it at DMM, and the keys the cache checks use. Never the demo key. */
	searchLogins: { identities(): SyncIdentity[]; keys(): Promise<ProviderTokens> };
	/** A connected provider's key, for DMM's transfers and requests; null without one, and for the demo. */
	providerToken(provider: ProviderId): Promise<string | null>;
	/** The same with the account it belongs to. */
	providerAccount(provider: ProviderId): Promise<{ id: string; token: string } | null>;
	/** Taken before work that waits: true while these logins and the DMM server are still the same (LibrarySession.scope). */
	loginScope(...logins: (ProviderId | 'dmm')[]): Scope;
	/** One provider's login, renewed if due, for DMM Cast; everything this device would hand a linked TV; the Easynews login to cast with. */
	login(provider: ProviderId): Promise<StoredCredential>;
	deviceState(): Promise<BrowserState>;
	easynewsLogin(): Promise<{ username: string; password: string } | null>;
	/** The library by title (Library's Titles view and the title page). */
	titles: TitleIndex;
	/** Trakt (scrobbling, watched history, resume points); null where nothing syncs (the QA build). */
	trakt: TrackerSync<TraktAccount> | null;
	/** Simkl, the same way. */
	simkl: TrackerSync<SimklAccount> | null;
	/** The sponsorship's DMM API key; null on Apple's platforms and where nothing syncs. */
	sponsor: SponsorAccount | null;
	/** The person's Easynews login and its search; null on Apple's platforms and where nothing syncs. */
	easynews: EasynewsAccount | null;
	/** Accounts parked beside the signed-in ones; null as above. */
	accounts: SavedAccounts | null;
	savedAccounts(provider: ProviderId): SavedAccount[];
	/** Signs in to another account of a provider, parking the current one. */
	addAccount(provider: ProviderId, credential: string | StoredCredential): Promise<void>;
	switchAccount(provider: ProviderId, id: string): Promise<void>;
	forgetAccount(provider: ProviderId, id: string): Promise<void>;
	/** Both of them, for what goes to every tracker (scrobbles, resume points). */
	trackers: TrackerSync[];
	/** Whether a real provider login is connected: the demo key alone never reaches a tracker. */
	trackersAvailable: boolean;
	/** Whether DMM can check one of the logins, so they and the settings are saved across devices: put.io alone it cannot. */
	syncs: boolean;
}

const NO_TRACKERS: TrackerSync[] = [];
const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children, session: injectedSession }: { children: React.ReactNode; session?: LibrarySession }) {
	const session = useMemo(() => injectedSession ?? new LibrarySession(), [injectedSession]);
	const [ready, setReady] = useState(false);
	/** The saved logins are read, and a tracker left beside the demo is gone: no screen may start a tracker's sync before. */
	const [loaded, setLoaded] = useState(false);
	const [startupError, setStartupError] = useState('');
	const [snapshot, setSnapshot] = useState<SessionSnapshot>(() => session.snapshot());
	const sync = useCallback(() => setSnapshot(session.snapshot()), [session]);
	const titles = useMemo(() => {
		const index = new TitleIndex({ identities: () => session.titleIdentities(), scope: (login) => session.scope(login), detail: (provider, itemId) => session.detail(provider, itemId), isDemo: (provider) => session.isDemo(provider) }, fileCacheStore);
		// Read now, so rows a provider lists come out as titles at once rather than after every provider has listed.
		void index.load();
		return index;
	}, [session]);
	const trakt = useMemo(() => (session.trakt ? new TrackerSync(session.trakt, watched, (provider) => session.isDemo(provider)) : null), [session]);
	const simkl = useMemo(
		() => (session.simkl ? new TrackerSync(session.simkl, watched, (provider) => session.isDemo(provider), documentStore('simkl-v1.json'), simklHttp, undefined, undefined, SIMKL) : null),
		[session]
	);
	const trackers = useMemo(() => [trakt, simkl].filter((tracker): tracker is TrackerSync<TraktAccount> | TrackerSync<SimklAccount> => Boolean(tracker)) as TrackerSync[], [trakt, simkl]);
	// Named once every provider has listed, like DMM web's library; the index asks only about releases it has not seen.
	const listing = Object.values(snapshot.loading).some(Boolean);
	useEffect(() => {
		if (ready && !listing && snapshot.items.length > 0) void titles.identify(snapshot.items);
	}, [listing, ready, snapshot.items, titles]);
	const bootstrap = useCallback(async () => {
		setReady(false);
		setStartupError('');
		try {
			await loadDmmOrigin();
			await Promise.all([session.loadCredentials(), webPrefs.load(), typeOverrides.load(), session.sponsor?.load(), session.easynews?.load(), session.accounts?.load()]);
			setLoaded(true);
			setReady(true);
			sync();
			// DMM web's Trakt login, when this device has none (or an older one), is used as it is; reading it starts a sync.
			void session.trakt?.adoptSaved();
			// This device's Simkl login, read once: reading it starts a sync.
			void session.simkl?.load();
			await session.refreshAll();
		} catch (error) {
			setStartupError(error instanceof Error ? error.message : 'Could not read secure account storage.');
			setReady(true);
		} finally {
			sync();
			setReady(true);
		}
	}, [session, sync, trakt]);

	// Coming back to the app reads what other devices sent to the trackers meanwhile (Trakt at most once a minute, Simkl every 15).
	useEffect(() => {
		const subscription = AppState.addEventListener('change', (state) => state === 'active' && trackers.forEach((tracker) => void tracker.sync()));
		return () => subscription.remove();
	}, [trackers]);

	useEffect(() => {
		const unsubscribe = session.subscribe(sync);
		// A changed setting is saved across devices along with the logins.
		const unsubscribeSettings = onSettingsChange(() => session.schedulePush());
		const unsubscribePrefs = webPrefs.subscribe((here) => here && session.schedulePush());
		void bootstrap();
		return () => {
			unsubscribe();
			unsubscribePrefs();
			unsubscribeSettings();
		};
	}, [bootstrap, session, sync]);

	const run = useCallback(
		async <T,>(operation: () => Promise<T>): Promise<T> => {
			const pending = operation();
			sync();
			try {
				return await pending;
			} finally {
				sync();
			}
		},
		[sync]
	);
	const connect = useCallback(
		(provider: ProviderId, credential: string | StoredCredential) => run(async () => {
			await session.connect(provider, credential);
			await session.refreshProvider(provider);
		}),
		[run, session]
	);
	const addAccount = useCallback((provider: ProviderId, credential: string | StoredCredential) => run(async () => {
		await session.addAccount(provider, credential);
		await session.refreshProvider(provider);
	}), [run, session]);
	const switchAccount = useCallback((provider: ProviderId, id: string) => run(async () => {
		await session.switchAccount(provider, id);
		await session.refreshProvider(provider);
	}), [run, session]);
	const forgetAccount = useCallback((provider: ProviderId, id: string) => session.forgetAccount(provider, id), [session]);
	const savedAccounts = useCallback((provider: ProviderId) => session.savedAccounts(provider), [session]);
	const disconnect = useCallback((provider: ProviderId) => run(() => session.disconnect(provider)), [run, session]);
	const refreshAll = useCallback(() => run(async () => {
		trackers.forEach((tracker) => void tracker.sync(true));
		await session.refreshAll();
	}), [run, session, trackers]);
	const detail = useCallback((provider: ProviderId, itemId: string) => run(() => session.detail(provider, itemId)), [run, session]);
	const openFile = useCallback((provider: ProviderId, item: LibraryItem, fileId: string) => session.openFile(provider, item, fileId), [session]);
	const add = useCallback((provider: ProviderId, magnet: string, account?: string) => run(() => session.add(provider, magnet, account)), [run, session]);
	const remove = useCallback((provider: ProviderId, itemId: string) => run(() => session.remove(provider, itemId)), [run, session]);
	const selectFiles = useCallback((item: LibraryItem, files: LibraryFile[]) => run(() => session.selectFiles(item, files)), [run, session]);
	const addMany = useCallback((provider: ProviderId, entries: readonly AddEntry[], options?: AddManyOptions, onProgress?: (finished: number, total: number) => void) => run(() => session.addMany(provider, entries, options, onProgress)), [run, session]);
	const addFile = useCallback((provider: ProviderId, file: PickedFile, still?: Scope) => run(() => session.addFile(provider, file, still)), [run, session]);
	const reinsert = useCallback((item: LibraryItem, fileIds?: string[]) => run(() => session.reinsert(item, fileIds)), [run, session]);
	const checkRdUncached = useCallback((onProgress?: (done: number, total: number) => void) => run(() => session.checkRdUncached(onProgress)), [run, session]);
	const linkState = useCallback((state: BrowserState) => run(async () => {
		const linked = await session.adoptState(state);
		session.schedulePush();
		return linked;
	}), [run, session]);
	const browserState = useCallback(async () => {
		const still = session.scope(...PROVIDERS, 'dmm');
		const state = await session.browserState();
		if (!still()) throw new LoginChanged();
		return state;
	}, [session]);
	const providerToken = useCallback((provider: ProviderId) => session.providerToken(provider), [session]);
	const providerAccount = useCallback((provider: ProviderId) => session.providerAccount(provider), [session]);
	const loginScope = useCallback((...logins: (ProviderId | 'dmm')[]) => session.scope(...logins), [session]);
	const login = useCallback((provider: ProviderId) => session.login(provider), [session]);
	const deviceState = useCallback(() => session.deviceState(), [session]);
	const easynewsLogin = useCallback(() => session.easynewsLogin(), [session]);
	const bulk = useCallback((action: 'delete' | 'reinsert', items: readonly LibraryItem[], onProgress?: (finished: number, total: number) => void) => run(() => session.bulk(action, items, onProgress)), [run, session]);

	const searchLogins = useMemo(() => ({ identities: () => session.titleIdentities(), keys: () => session.providerKeys() }), [session]);
	const cachedHashes = useCallback((provider: ProbeProvider, hashes: readonly string[], signal?: AbortSignal) => session.cachedHashes(provider, hashes, signal), [session]);
	const titleIdentity = useCallback(() => session.titleIdentities()[0], [session]);
	const heldLinks = useCallback((item: LibraryItem) => session.heldLinks(item), [session]);
	const loginForDmm = useCallback((provider: ProviderId) => session.loginForDmm(provider), [session]);
	const merge = useCallback((groups: readonly LibraryItem[][], onProgress?: (finished: number, total: number) => void) => run(() => session.merge(groups, onProgress)), [run, session]);

	const value = useMemo<AppContextValue>(
		() => ({
			ready,
			startupError: startupError || undefined,
			snapshot,
			connect,
			disconnect,
			refreshAll,
			detail,
			openFile,
			add,
			remove,
			selectFiles,
			addMany,
			addFile,
			reinsert,
			bulk,
			merge,
			heldLinks,
			cachedHashes,
			titleIdentity,
			loginForDmm,
			checkRdUncached,
			retryStartup: bootstrap,
			linkState,
			browserState,
			searchLogins,
			providerToken,
			providerAccount,
			loginScope,
			login,
			deviceState,
			easynewsLogin,
			titles,
			trakt: loaded ? trakt : null,
			simkl: loaded ? simkl : null,
			sponsor: session.sponsor,
			easynews: session.easynews,
			accounts: session.accounts,
			savedAccounts,
			addAccount,
			switchAccount,
			forgetAccount,
			trackers: loaded ? trackers : NO_TRACKERS,
			trackersAvailable: session.hasRealLogin,
			syncs: session.titleIdentities().length > 0,
		}),
		[searchLogins, merge, heldLinks, cachedHashes, titleIdentity, loginForDmm, login, deviceState, easynewsLogin, providerToken, providerAccount, loginScope, savedAccounts, addAccount, switchAccount, forgetAccount, titles, loaded, trakt, simkl, trackers, add, addFile, addMany, browserState, bulk, checkRdUncached, linkState, reinsert, bootstrap, connect, detail, disconnect, openFile, ready, refreshAll, remove, selectFiles, snapshot, startupError]
	);

	return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export const useApp = (): AppContextValue => {
	const context = useContext(AppContext);
	if (!context) throw new Error('useApp must be used inside AppProvider');
	return context;
};
