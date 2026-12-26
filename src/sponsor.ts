import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { readValue, type BrowserState } from './sync';
import { DMM_ORIGIN } from './tvLink';

/**
 * The sponsorship DMM web's Settings link with a DMM API key. The key is exchanged for a token that lasts days;
 * the token goes out as `x-dmm-sponsor` with the requests that need it. DMM web's src/hooks/useSponsor.ts, whose
 * synced keys both sides share.
 */
const KEY = 'dmm:apiKey';
const TOKEN = 'dmm:sponsorToken';
export const SPONSOR_KEYS = [KEY, TOKEN];
/** Renewed once inside its last day, as DMM web does. */
const RENEW_WITHIN_MS = 24 * 3600_000;

interface Stored {
	apiKey?: string;
	token?: string;
	expiresAt?: number;
	/** The key disconnected here: a copy DMM still holds is not taken back. */
	declined?: string;
}
interface Answer {
	isSponsor?: boolean;
	token?: string;
	expiresIn?: number;
	error?: string;
}
export type SponsorSend = (path: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; data: Answer | null }>;

const dmmSend: SponsorSend = async (path, init) => {
	const res = await fetch(`${DMM_ORIGIN}${path}`, init);
	return { status: res.status, data: (await res.json().catch(() => null)) as Answer | null };
};

const STORE_KEY = 'dmm.library.sponsor';
const secureStore = {
	read: async (): Promise<string | null> => (Platform.OS === 'web' ? null : SecureStore.getItemAsync(STORE_KEY)),
	write: async (text: string): Promise<void> => {
		if (Platform.OS !== 'web') await SecureStore.setItemAsync(STORE_KEY, text);
	},
};

export class SponsorAccount {
	private stored: Stored = {};
	private loaded: Promise<void> | null = null;
	private asking: Promise<string | null> | null = null;
	private readonly listeners = new Set<() => void>();
	/** Disconnected here: the next save takes the key out of DMM's store too. */
	removed = false;
	version = 0;

	constructor(private readonly changed: (linked?: boolean) => void, private readonly send: SponsorSend = dmmSend, private readonly store = secureStore, private readonly now: () => number = Date.now) {}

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

	/** The key, for the pages that show it to paste into another app. */
	get apiKey(): string | null {
		return this.stored.apiKey ?? null;
	}
	get active(): boolean {
		return Boolean(this.stored.token && (this.stored.expiresAt ?? 0) > this.now());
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
		this.stored = stored;
		this.notify();
		await this.store.write(JSON.stringify(stored));
	}

	/** Checks a pasted key with DMM and keeps it only when it belongs to an active sponsorship. */
	async link(input: string): Promise<void> {
		await this.load();
		const apiKey = input.trim();
		if (!apiKey) throw new Error('Paste your DMM API key.');
		const { status, data } = await this.exchange(apiKey);
		if (!data?.isSponsor || !data.token) throw new Error(data?.error || `DMM answered ${status} for that key.`);
		this.removed = false;
		await this.save({ apiKey, token: data.token, expiresAt: this.expiry(data) });
		this.changed(true);
	}

	async disconnect(): Promise<void> {
		await this.load();
		this.removed = true;
		await this.save(this.stored.apiKey ? { declined: this.stored.apiKey } : {});
		this.changed();
	}

	/** Signed out of every provider: the next person must not inherit this key. */
	async forget(): Promise<void> {
		await this.load();
		this.removed = false;
		await this.save({});
	}

	/** The token for a sponsor request, renewed or minted again when needed; null without an active sponsorship. */
	async token(): Promise<string | null> {
		await this.load();
		if (this.active && this.stored.expiresAt! - this.now() > RENEW_WITHIN_MS) return this.stored.token!;
		if (!this.stored.apiKey && !this.active) return null;
		this.asking ??= this.renew().finally(() => (this.asking = null));
		return this.asking;
	}

	private async renew(): Promise<string | null> {
		const before = this.stored;
		const current = this.active ? before.token! : null;
		// Offline, a 429 or a 5xx says nothing about the sponsorship: a token still valid goes on being used.
		const answer = await (before.apiKey ? this.exchange(before.apiKey) : this.send('/api/sponsor/status', { method: 'GET', headers: { 'x-dmm-sponsor': current! } })).catch(() => null);
		// Linked, disconnected or adopted meanwhile: that wins.
		if (this.stored !== before) return this.active ? this.stored.token! : null;
		if (answer?.data?.isSponsor && answer.data.token) {
			await this.save({ ...before, token: answer.data.token, expiresAt: this.expiry(answer.data) });
			this.changed();
			return answer.data.token;
		}
		if (answer && (answer.data?.isSponsor === false) && [200, 401, 404].includes(answer.status)) {
			// Lapsed: the key stays, and works again by itself once the sponsorship does.
			await this.save({ apiKey: before.apiKey });
			return null;
		}
		return current;
	}

	private exchange(apiKey: string) {
		return this.send('/api/sponsor/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey }) });
	}
	private expiry = (answer: Answer): number => this.now() + (answer.expiresIn ?? 3600) * 1000;

	/** Takes the key DMM web or another device saved, when this device has none or another. */
	async adopt(state: BrowserState): Promise<void> {
		await this.load();
		const apiKey = readValue(state[KEY]) ?? undefined;
		if (!apiKey || apiKey === this.stored.apiKey || apiKey === this.stored.declined) return;
		// Ours was linked here and is saved with the next push.
		if (this.stored.apiKey) return;
		await this.save({ apiKey });
		void this.token().catch(() => undefined);
	}

	/** What a save across devices carries, in DMM web's formats. */
	state(): BrowserState {
		const { apiKey, token, expiresAt } = this.stored;
		if (!apiKey) return {};
		return { [KEY]: JSON.stringify(apiKey), ...(this.active ? { [TOKEN]: JSON.stringify({ value: token, expiry: expiresAt }) } : {}) };
	}
}

export const createSponsor = (changed: (linked?: boolean) => void): SponsorAccount | null => new SponsorAccount(changed);
