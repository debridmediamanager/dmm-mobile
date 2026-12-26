import type { LibraryItem } from './model';

/**
 * Premiumize lists its transfers without info hashes. Each keeps the link it was made from: `job/src` redirects to
 * its magnet. A transfer's source never changes, so an answer is kept for good (DMM web's resolvePremiumizeTransferHashes).
 */
const SOURCE = 'https://www.premiumize.me/api/job/src?id=';
const AT_ONCE = 8;
/** One request each: a big library's older transfers follow on the next refreshes. */
const PER_LISTING = 200;

export interface HashStore {
	read(): Promise<string | null>;
	write(text: string): Promise<void>;
}
type Ask = (url: string, init: RequestInit) => Promise<{ status: number; headers: { get(name: string): string | null } }>;
const transferOf = (item: LibraryItem): string | null => (item.id.startsWith('pm:t:') ? item.id.slice(5) : null);

export class PmHashes {
	/** '' for a transfer made from a link or a .torrent file, which names no magnet. */
	private known = new Map<string, string>();
	private loading: Promise<void> | null = null;
	/** Where answers outlive the app; none in tests. */
	store: HashStore | null = null;

	constructor(private readonly ask: Ask = (url, init) => fetch(url, init)) {}

	private load(): Promise<void> {
		return (this.loading ??= (this.store?.read() ?? Promise.resolve(null)).then((text) => {
			for (const [id, hash] of Object.entries(text ? (JSON.parse(text) as Record<string, string>) : {})) if (!this.known.has(id)) this.known.set(id, hash);
		}).catch(() => undefined));
	}
	private save(): void {
		void this.store?.write(JSON.stringify(Object.fromEntries(this.known))).catch(() => undefined);
	}

	/** A transfer the app has just made from this hash. */
	async learn(transferId: string, hash: string): Promise<void> {
		await this.load();
		this.known.set(transferId, hash.toLowerCase());
		this.save();
	}

	/** The rows with their hashes; one Premiumize does not answer for stays without, and is asked about again. */
	async fill(items: LibraryItem[], token: string, signal?: AbortSignal): Promise<LibraryItem[]> {
		await this.load();
		const ids = items.flatMap((item) => transferOf(item) ?? []).filter((id) => !this.known.has(id)).slice(0, PER_LISTING);
		let next = 0;
		await Promise.all(Array.from({ length: Math.min(AT_ONCE, ids.length) }, async () => {
			while (next < ids.length && !signal?.aborted) {
				const id = ids[next++];
				try {
					// The redirect is the answer: there is nothing to follow at a magnet.
					const { status, headers } = await this.ask(SOURCE + encodeURIComponent(id), { headers: { Authorization: `Bearer ${token}` }, redirect: 'manual', signal });
					const hash = /urn:btih:([a-f0-9]{40})/i.exec(headers.get('location') ?? '')?.[1];
					if (hash) this.known.set(id, hash.toLowerCase());
					else if (status === 200) this.known.set(id, '');
				} catch {
					// Asked again with the next refresh.
				}
			}
		}));
		if (ids.length) this.save();
		return items.map((item) => {
			const hash = this.known.get(transferOf(item) ?? '');
			return hash ? { ...item, hash } : item;
		});
	}
}

export const pmHashes = new PmHashes();
