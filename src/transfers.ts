import { callDmm, DmmError, errorText, type DmmFetch } from './dmmCall';
import type { CacheStore } from './titleIndex';
import type { TransferRow, TransfersResponse } from './web/utils/transfers';

/** DMM web's Transfers page (dmm src/pages/transfers.tsx, src/utils/debridUploader.ts): the jobs that put a release into Real-Debrid. */
export type { TransferRow };

/** The page asks again this often while it is open. */
export const POLL_MS = 5000;
const RD_KEY = 'x-rd-api-key';

/** One page of the account's transfers, newest first; `cursor` is the `next` of the page before. The key goes in a header, never the URL. */
export async function fetchTransfers(rdKey: string, cursor: string | null, fetcher?: DmmFetch): Promise<TransfersResponse> {
	const data = await callDmm(`/api/transfers${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, { headers: { [RD_KEY]: rdKey } }, fetcher);
	return {
		transfers: Array.isArray(data.transfers) ? data.transfers : [],
		degraded: Array.isArray(data.degraded) ? data.degraded : [],
		next: typeof data.next === 'string' && data.next ? data.next : null,
	};
}

/** Stops a running job, or clears a finished one. The service lets only the account it was started for do it. */
export async function deleteTransfer(row: Pick<TransferRow, 'source' | 'id' | 'releaseId'>, rdKey: string, fetcher?: DmmFetch): Promise<void> {
	const release = row.source === 'nzb2rd' && row.releaseId ? `?releaseId=${encodeURIComponent(row.releaseId)}` : '';
	await callDmm(`/api/${row.source === 'nzb2rd' ? 'nzb2rd' : 'debrid-uploader'}/jobs/${encodeURIComponent(row.id)}${release}`, { method: 'DELETE', headers: { [RD_KEY]: rdKey } }, fetcher);
}

/** Only the submitter can stop a job; one this account joined is somebody else's. */
export const canRemove = (row: Pick<TransferRow, 'joined'>): boolean => !row.joined;

/** A failed TorBox transfer can be sent again until a newer one of the same release is listed. */
export const canRetry = (row: TransferRow, rows: readonly TransferRow[], hasTorBox: boolean): boolean =>
	row.source === 'debrid' && row.status === 'failed' && Boolean(row.hash) && Boolean(row.imdbId) && hasTorBox && !rows.some((other) => other.source === 'debrid' && other.hash === row.hash && other.createdAt > row.createdAt);

/** The library's Send to Real-Debrid: TorBox is the only service DMM can send from. */
export const canSendToRd = (item: { provider: string; hash: string }, connected: readonly string[]): boolean => item.provider === 'tb' && /^[a-f0-9]{40}$/i.test(item.hash) && connected.includes('rd') && connected.includes('tb');

export const pageOf = (kind: 'movie' | 'tv', imdbId: string, season?: number): string | undefined => (kind === 'movie' ? `/movie/${imdbId}` : season === undefined ? undefined : `/show/${imdbId}/${season}`);

/** Sends the user's own NZB to Real-Debrid through DMM's Usenet. DMM serves this route to its own pages, and to the app with a search token (`proof`). */
export async function uploadNzb(input: { nzbText: string; name: string; rdKey: string; oauth?: { clientId: string; clientSecret: string; refreshToken: string } | null; imdbId?: string; returnPath?: string }, sponsorToken: string | null, fetcher?: DmmFetch, proof: Record<string, string> = {}): Promise<void> {
	await callDmm('/api/nzb2rd/upload', { method: 'POST', headers: { ...proof, ...(sponsorToken ? { 'x-dmm-sponsor': sponsorToken } : {}) }, json: input }, fetcher);
}

/** A job this device started or joined. The list itself is the account's, on DMM; this only says whose Real-Debrid the result still has to reach. */
export interface TrackedJob {
	id: string;
	hash: string;
	createdAt: number;
	/** Joined rather than started: it lands in the starter's Real-Debrid, so this device adds the result to the user's own. */
	adopted: boolean;
	rdAdded?: boolean;
}

interface Job {
	id: string;
	status: string;
	info_hash?: string | null;
	error?: string | null;
}

export interface SendInput {
	hash: string;
	imdbId: string;
	title?: string;
	sizeBytes?: number;
	returnPath?: string;
}
/** `started`: follow it on Transfers. `done`: it is in the user's Real-Debrid. */
export type SendOutcome = 'started' | 'done';

const MAX_TRACKED = 100;
const MAX_POLLS = 360;
/** A joined job is looked at again on opening Transfers for this long: Android stops the app's own polling in the background. */
const OWED_FOR_MS = 3 * 24 * 3600_000;

export class TransferTracker {
	private jobs: TrackedJob[] = [];
	private loaded: Promise<void> | null = null;
	private readonly delivering = new Map<string, Promise<void>>();
	private readonly following = new Set<string>();

	constructor(private readonly store: CacheStore, private readonly fetcher?: DmmFetch, private readonly wait: (ms: number) => Promise<unknown> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), private readonly now: () => number = Date.now) {}

	load(): Promise<void> {
		this.loaded ??= this.store.read().then((text) => {
			const parsed = text ? JSON.parse(text) : [];
			if (Array.isArray(parsed)) this.jobs = parsed;
		}).catch(() => undefined);
		return this.loaded;
	}

	private async track(job: TrackedJob): Promise<void> {
		this.jobs = [job, ...this.jobs.filter((other) => other.id !== job.id)].slice(0, MAX_TRACKED);
		await this.store.write(JSON.stringify(this.jobs)).catch(() => undefined);
	}
	private find = (id: string): TrackedJob | undefined => this.jobs.find((job) => job.id === id);
	private read = (id: string): Promise<Job> => callDmm(`/api/debrid-uploader/jobs/${encodeURIComponent(id)}`, {}, this.fetcher);

	/** Puts a joined job's finished torrent into the user's Real-Debrid, once however many callers notice it finished. */
	private deliver(id: string, infoHash: string | null | undefined, addToRd: (hash: string) => Promise<void>): Promise<void> {
		const job = this.find(id);
		if (!job || !job.adopted || job.rdAdded) return Promise.resolve();
		if (!infoHash) return Promise.reject(new Error('The transfer finished but its torrent hash is missing. Try again.'));
		const running = this.delivering.get(id);
		if (running) return running;
		const run = addToRd(infoHash)
			.then(() => this.track({ ...job, rdAdded: true }))
			.finally(() => this.delivering.delete(id));
		this.delivering.set(id, run);
		return run;
	}

	/**
	 * Sends a release TorBox has to the user's Real-Debrid. One transfer per release: one this device already knows, or
	 * one DMM knows from anybody, is joined rather than started again, and still ends in this user's Real-Debrid.
	 */
	async send(input: SendInput, keys: { rd: string; tb: string; sponsor: string | null }, addToRd: (hash: string) => Promise<void>): Promise<SendOutcome> {
		await this.load();
		const known = this.jobs.find((job) => job.hash === input.hash.toLowerCase());
		if (known) {
			// Failed, or gone from the service: sent again.
			const job = await this.read(known.id).catch(() => null);
			if (job && job.status !== 'failed') {
				if (job.status === 'completed') {
					await this.deliver(known.id, job.info_hash, addToRd);
					return 'done';
				}
				if (known.adopted) void this.follow(known.id, addToRd);
				return 'started';
			}
		}
		const answer = await callDmm(
			'/api/debrid-uploader/jobs',
			{ method: 'POST', headers: keys.sponsor ? { 'x-dmm-sponsor': keys.sponsor } : {}, json: { hash: input.hash, imdbId: input.imdbId, rdKey: keys.rd, tbKey: keys.tb, sizeBytes: input.sizeBytes, title: input.title, returnPath: input.returnPath } },
			this.fetcher
		);
		const joined = Boolean(answer.duplicate);
		const id = String((joined ? answer.jobId : answer.id) ?? '');
		if (!id) throw new Error('DMM started no transfer. Try again.');
		await this.track({ id, hash: input.hash.toLowerCase(), createdAt: this.now(), adopted: joined, ...(answer.addedToRd ? { rdAdded: true } : {}) });
		if (answer.duplicate === 'completed') {
			await this.deliver(id, answer.rewrittenHash, addToRd);
			return 'done';
		}
		if (joined) void this.follow(id, addToRd);
		return 'started';
	}

	/** Waits in the background for a joined job to finish. */
	private async follow(id: string, addToRd: (hash: string) => Promise<void>): Promise<void> {
		if (this.following.has(id)) return;
		this.following.add(id);
		try {
			for (let poll = 0; poll < MAX_POLLS; poll++) {
				await this.wait(POLL_MS);
				const job = await this.read(id).catch(() => null);
				if (job?.status === 'failed') return;
				if (job?.status !== 'completed') continue;
				await this.deliver(id, job.info_hash, addToRd).catch(() => undefined);
				return;
			}
		} finally {
			this.following.delete(id);
		}
	}

	/** Joined jobs that finished while the app was not running. */
	async deliverOwed(addToRd: (hash: string) => Promise<void>): Promise<void> {
		await this.load();
		const owed = this.jobs.filter((job) => job.adopted && !job.rdAdded && this.now() - job.createdAt < OWED_FOR_MS);
		for (const { id } of owed) {
			const job = await this.read(id).catch(() => null);
			if (job?.status === 'completed') await this.deliver(id, job.info_hash, addToRd).catch(() => undefined);
		}
	}
}

export { DmmError, errorText };
