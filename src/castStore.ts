import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { CAST_SERVICES, castSettings, easynewsLogin, updateCast, type CastLogin, type CastService } from './cast';
import { http, type Http } from './dmmCall';
import type { ProviderId } from './model';
import type { PrefName } from './webPrefs';

/**
 * This device's DMM Cast tokens, one per account. They stay on the device, as
 * DMM web keeps its cast tokens in one browser; the token is the same every time an account is set up.
 */
interface Saved {
	tokens: Partial<Record<CastService, { token: string; account: string }>>;
}
export interface CastStoreFile {
	read(): Promise<string | null>;
	write(text: string): Promise<void>;
}
const KEY = 'dmm.library.cast';
const secureFile: CastStoreFile = {
	read: async () => (Platform.OS === 'web' ? null : SecureStore.getItemAsync(KEY)),
	write: async (text) => {
		if (Platform.OS !== 'web') await SecureStore.setItemAsync(KEY, text);
	},
};

/** Which account a login is, without keeping any of it: its name, or a short digest of a pasted key. */
export function accountOf(login: CastLogin): string {
	if (login.label) return login.label;
	let digest = 5381;
	for (const char of login.refresh ?? login.token) digest = ((digest * 33) ^ char.charCodeAt(0)) >>> 0;
	return `#${digest.toString(36)}`;
}

export class CastStore {
	private saved: Promise<Saved> | null = null;
	constructor(private readonly file: CastStoreFile = secureFile) {}

	private load(): Promise<Saved> {
		this.saved ??= this.file.read().then((raw) => (raw ? (JSON.parse(raw) as Saved) : { tokens: {} })).catch(() => ({ tokens: {} }));
		return this.saved;
	}
	private async save(next: Saved): Promise<void> {
		this.saved = Promise.resolve(next);
		await this.file.write(JSON.stringify(next));
	}

	/** The services set up on this device. */
	async services(): Promise<CastService[]> {
		const { tokens } = await this.load();
		return CAST_SERVICES.map(({ id }) => id).filter((id) => tokens[id]);
	}
	/** The token of this very account; another account's is not offered. */
	async token(service: CastService, login: CastLogin): Promise<string | null> {
		const entry = (await this.load()).tokens[service];
		return entry && entry.account === accountOf(login) ? entry.token : null;
	}
	async setToken(service: CastService, login: CastLogin, token: string): Promise<void> {
		const saved = await this.load();
		await this.save({ ...saved, tokens: { ...saved.tokens, [service]: { token, account: accountOf(login) } } });
	}

	/** Signed out of everything: whoever signs in next must not cast with these. */
	async clear(): Promise<void> {
		const saved = await this.load();
		if (Object.keys(saved.tokens).length) await this.save({ tokens: {} });
	}
}
export const castStore = new CastStore();

export interface CastApp {
	login(provider: Exclude<CastService, 'en'>): Promise<CastLogin>;
	easynewsLogin(): Promise<{ username: string; password: string } | null>;
	loginScope(...logins: (ProviderId | 'dmm')[]): () => boolean;
	/** The Easynews login as it is now, which no scope covers. */
	easynews?: { readonly username: string | null } | null;
}
/** The login a service casts with; null when there is none. A sponsor token for the same calls is read after it. */
export async function castLogin(service: CastService, app: CastApp): Promise<CastLogin | null> {
	const still = app.loginScope('dmm', ...(service === 'en' ? [] : [service]));
	if (service !== 'en') return { ...(await app.login(service)), still };
	const account = await app.easynewsLogin();
	return account && { ...easynewsLogin(account.username, account.password), still: () => still() && (!app.easynews || app.easynews.username === account.username) };
}

/** Sends changed casting settings to every addon set up here; one whose account is no longer signed in is left as it is. */
async function pushOnce(app: CastApp, prefs: { get(name: PrefName): string; on(name: PrefName): boolean }, sponsor: () => Promise<string | null>, store: CastStore = castStore, fetcher: Http = http): Promise<void> {
	const failed: string[] = [];
	for (const service of await store.services()) {
		const login = await castLogin(service, app).catch(() => null);
		const token = login && (await store.token(service, login));
		if (!token) continue;
		try {
			const next = await updateCast(service, login, token, castSettings(service, prefs), await sponsor(), fetcher);
			if (next !== token) await store.setToken(service, login, next);
		} catch (error) {
			failed.push(error instanceof Error ? error.message : String(error));
		}
	}
	if (failed.length) throw new Error([...new Set(failed)].join(' '));
}

let pushing: Promise<unknown> = Promise.resolve();
/** One push after another, each with the settings as they are when it starts, so an older one never lands last. */
export function pushCastSettings(...args: Parameters<typeof pushOnce>): Promise<void> {
	const next = pushing.catch(() => undefined).then(() => pushOnce(...args));
	pushing = next;
	return next;
}
