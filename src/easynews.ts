import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type { BrowserState } from './sync';
import { DMM_ORIGIN } from './tvLink';
import { safeNzbName } from './web/utils/nzbName';
import type { EasynewsResult } from './webStubs/services/easynews';

export type { EasynewsResult };

/** The person's own Easynews login (DMM web's `en:account`). DMM searches Easynews with it per request and keeps none. */
export interface EasynewsLogin {
	username: string;
	password: string;
}
export interface EasynewsTarget {
	title: string;
	year?: string;
	seasonNum?: number;
	/** A show's origin countries (ISO codes), so The.Office.PL stays off The Office (US). */
	countries?: string[];
}

const KEY = 'en:account';
export const EASYNEWS_KEYS = [KEY];

interface Stored {
	login?: EasynewsLogin;
	/** Signed in here and not saved at DMM yet. */
	unsaved?: boolean;
	/** The username signed out here: a copy DMM still holds is not taken back. */
	declined?: string;
	/** DMM web's `en:sendToZurg`, which it keeps per browser: this device's own, on unless switched off. */
	sendToZurg?: boolean;
}
const SIGN_IN = 'Sign in to Easynews in Accounts first.';
export type EasynewsSend = (path: string, body: Record<string, unknown>, headers?: Record<string, string>) => Promise<{ status: number; data: Record<string, unknown> | null }>;

const dmmSend: EasynewsSend = async (path, body, headers) => {
	const res = await fetch(`${DMM_ORIGIN}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
	return { status: res.status, data: (await res.json().catch(() => null)) as Record<string, unknown> | null };
};

const STORE_KEY = 'dmm.library.easynews';
const secureStore = {
	read: async (): Promise<string | null> => (Platform.OS === 'web' ? null : SecureStore.getItemAsync(STORE_KEY)),
	write: async (text: string): Promise<void> => {
		if (Platform.OS !== 'web') await SecureStore.setItemAsync(STORE_KEY, text);
	},
};

function readLogin(raw: string | undefined): EasynewsLogin | null {
	try {
		const { username, password } = JSON.parse(raw ?? '') as Partial<EasynewsLogin>;
		return typeof username === 'string' && username && typeof password === 'string' && password ? { username, password } : null;
	} catch {
		return null;
	}
}

export class EasynewsAccount {
	private stored: Stored = {};
	private loaded: Promise<void> | null = null;
	private readonly listeners = new Set<() => void>();
	/** Signed out here: the next save takes the login out of DMM's store too. */
	removed = false;
	version = 0;

	constructor(private readonly changed: () => void, private readonly send: EasynewsSend = dmmSend, private readonly store = secureStore) {}

	load(): Promise<void> {
		this.loaded ??= this.store
			.read()
			.then((raw) => {
				if (raw) this.stored = JSON.parse(raw) as Stored;
			})
			.catch(() => undefined)
			.then(() => this.notify());
		return this.loaded;
	}

	get login(): EasynewsLogin | null {
		return this.stored.login ?? null;
	}
	get username(): string | null {
		return this.stored.login?.username ?? null;
	}

	/** Whether Easynews results offer Send to zurg. */
	get sendsToZurg(): boolean {
		return this.stored.sendToZurg !== false;
	}
	async setSendsToZurg(sendToZurg: boolean): Promise<void> {
		await this.load();
		await this.save({ ...this.stored, sendToZurg });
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
	private async save(stored: Stored): Promise<void> {
		this.stored = { sendToZurg: this.stored.sendToZurg, ...stored };
		this.notify();
		await this.store.write(JSON.stringify(this.stored));
	}

	/** Kept only once Easynews has accepted it. */
	async signIn(username: string, password: string): Promise<void> {
		await this.load();
		const login = { username: username.trim(), password };
		if (!login.username || !password) throw new Error('Enter your Easynews username and password.');
		await this.ask('/api/easynews/account', login, {});
		this.removed = false;
		await this.save({ login, unsaved: true });
		this.changed();
	}

	async signOut(): Promise<void> {
		await this.load();
		this.removed = true;
		await this.save({ declined: this.stored.login?.username });
		this.changed();
	}

	/** Signed out of everything: the next person must not inherit this login. */
	async forget(): Promise<void> {
		await this.load();
		this.removed = false;
		await this.save({ sendToZurg: undefined });
	}

	/** Takes the login DMM web or another device saved: a password changed there replaces ours, unless ours is newer. */
	async adopt(state: BrowserState): Promise<void> {
		await this.load();
		const login = readLogin(state[KEY]);
		if (!login || this.stored.unsaved || login.username === this.stored.declined) return;
		if (login.username === this.stored.login?.username && login.password === this.stored.login.password) return;
		await this.save({ login });
	}

	/** What a save across devices carries: only a login made here. */
	state(): BrowserState {
		return this.stored.login && this.stored.unsaved ? { [KEY]: JSON.stringify(this.stored.login) } : {};
	}

	/** DMM saved `sent`; a login made meanwhile still waits. */
	async saved(sent: BrowserState): Promise<void> {
		if (sent[KEY] && sent[KEY] === this.state()[KEY]) await this.save({ login: this.stored.login });
	}

	private async ask(path: string, login: EasynewsLogin | undefined, body: Record<string, unknown>, headers?: Record<string, string>): Promise<Record<string, unknown>> {
		if (!login) throw new Error(SIGN_IN);
		const { status, data } = await this.send(path, { ...body, ...login }, ...(headers ? [headers] : []));
		if (status === 200 && data) return data;
		throw new Error(typeof data?.error === 'string' ? data.error : `DMM answered ${status} for Easynews.`);
	}

	/** Easynews' files for a film or a show's season, for a title's Usenet results. */
	async search(target: EasynewsTarget): Promise<EasynewsResult[]> {
		await this.load();
		const { results } = await this.ask('/api/easynews/search', this.stored.login, { ...target });
		return Array.isArray(results) ? (results as EasynewsResult[]) : [];
	}

	/**
	 * A result's signed link, new on every call and free of the login: a player can open it as it is. With the title it
	 * was found for, DMM also keeps the result's NZB for that title's Usenet table, as it does for DMM web.
	 */
	async link(result: EasynewsResult, title?: { imdbId: string; kind: 'movie' | 'show' }): Promise<string> {
		await this.load();
		const { url } = await this.ask('/api/easynews/link', this.stored.login, { path: result.path, ...(title && { ...title, sig: result.sig, size: result.size }) });
		if (typeof url !== 'string') throw new Error('Easynews did not hand out a link.');
		return url;
	}

	/** Pins this exact file on a sponsor's wanted list, for their zurg to grab. */
	async sendToZurg(result: EasynewsResult, title: { imdbId: string; kind: 'movie' | 'show'; title: string }, sponsorToken: string): Promise<void> {
		await this.load();
		await this.ask('/api/easynews/send', this.stored.login, { path: result.path, sig: result.sig, size: result.size, ...title }, { 'x-dmm-sponsor': sponsorToken });
	}

	/** The file's NZB, cleaned by DMM like an indexer's. */
	async nzb(result: EasynewsResult, title: { imdbId: string; kind: 'movie' | 'show' }, get: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init)): Promise<{ name: string; text: string }> {
		await this.load();
		if (!this.stored.login) throw new Error(SIGN_IN);
		const res = await get(`${DMM_ORIGIN}/api/easynews/nzb`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...title, path: result.path, sig: result.sig, size: result.size, ...this.stored.login }) });
		if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error || `DMM answered ${res.status} for Easynews.`);
		return { name: safeNzbName(result.title), text: await res.text() };
	}
}

export const createEasynews = (changed: () => void): EasynewsAccount | null => new EasynewsAccount(changed);
