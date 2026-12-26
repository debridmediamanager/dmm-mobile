import type { SyncIdentity } from './sync';
import { DMM_ORIGIN } from './tvLink';

/**
 * The token DMM's release search, availability and report routes ask for. DMM web's pages get one by being a page;
 * the app proves a provider login instead (dmm src/pages/api/challenge.ts, POST), as it does to sync.
 */
export type SearchToken = [token: string, hash: string];

/** DMM accepts a token for 30 minutes; DMM web reuses one for 25. */
const REUSE_MS = 25 * 60_000;

/** The DMM server does not hand search tokens to apps: a version from before it could, or a self-host without it. */
export class SearchUnavailable extends Error {
	constructor() {
		super('This DMM server does not offer release search to apps yet. Open the title on DMM web instead.');
		this.name = 'SearchUnavailable';
	}
}

export type SendIdentity = (identity: SyncIdentity) => Promise<{ status: number; data: { token?: string; hash?: string; error?: string } | null }>;

const dmmSend: SendIdentity = async (identity) => {
	const res = await fetch(`${DMM_ORIGIN}/api/challenge`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity }) });
	return { status: res.status, data: await res.json().catch(() => null) };
};

export class SearchTokens {
	private held: { token: SearchToken; until: number; origin: string } | null = null;
	private asking: Promise<SearchToken> | null = null;
	/** Set by the session: the logins that can vouch for this device, Real-Debrid's last. */
	identities: () => SyncIdentity[] = () => [];

	constructor(private readonly send: SendIdentity = dmmSend, private readonly now: () => number = Date.now) {}

	async get(): Promise<SearchToken> {
		if (this.held && this.held.until > this.now() && this.held.origin === DMM_ORIGIN) return this.held.token;
		// A search asks for several at once: one request answers them all.
		this.asking ??= this.mint().finally(() => (this.asking = null));
		return this.asking;
	}

	/** DMM turned the token down, or the logins changed. */
	forget(): void {
		this.held = null;
	}

	private async mint(): Promise<SearchToken> {
		const identities = this.identities();
		if (identities.length === 0) throw new Error('Sign in to a provider to search for releases.');
		const origin = DMM_ORIGIN;
		let refusal = '';
		for (const identity of identities) {
			const { status, data } = await this.send(identity);
			if (status === 200 && data?.token && data.hash) {
				const token: SearchToken = [data.token, data.hash];
				this.held = { token, until: this.now() + REUSE_MS, origin };
				return token;
			}
			// 405 from a DMM without this; 403 from one that takes the app for a script. Another login changes neither.
			if (status === 403 || status === 404 || status === 405) throw new SearchUnavailable();
			if (status === 429) throw new Error('DMM is limiting searches from this account. Try again in a few minutes.');
			refusal = data?.error ?? `DMM answered ${status}.`;
		}
		throw new Error(refusal);
	}
}

export const searchToken = new SearchTokens();

/** The search token as headers, for DMM routes that answer its own pages. Empty from a DMM that mints none for apps: it then refuses in its own words. */
export async function appTokenHeaders(): Promise<Record<string, string>> {
	try {
		const [token, hash] = await searchToken.get();
		return { 'x-dmm-app-token': token, 'x-dmm-app-hash': hash };
	} catch {
		return {};
	}
}
