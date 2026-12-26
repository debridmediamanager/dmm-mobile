import { callDmm, DmmError, errorText, type DmmFetch } from './dmmCall';
import type { CacheStore } from './titleIndex';
import { DMM_ORIGIN } from './tvLink';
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
	/** The DMM server it runs on and the Real-Debrid account it is for (`ownerOf`): it is delivered to no other. */
	owner: string;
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
/** Adds to the Real-Debrid account named, and fails when another one is signed in. */
export type AddToRd = (hash: string, account: string) => Promise<void>;
const ownerOf = (account: string): string => `${DMM_ORIGIN} ${account}`;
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
		this.jobs = [job, ...this.jobs.filter((other) => !(other.id === job.id && other.owner === job.owner))].slice(0, MAX_TRACKED);
		await this.store.write(JSON.stringify(this.jobs)).catch(() => undefined);
	}
	private read = (id: string): Promise<Job> => callDmm(`/api/debrid-uploader/jobs/${encodeURIComponent(id)}`, {}, this.fetcher);

	/** Puts a joined job's finished torrent into the user's Real-Debrid, once however many callers notice it finished. */
	private deliver({ id, owner }: TrackedJob, infoHash: string | null | undefined, account: string, addToRd: AddToRd): Promise<void> {
		const job = this.jobs.find((other) => other.id === id && other.owner === owner);
		if (!job || !job.adopted || job.rdAdded) return Promise.resolve();
		if (!infoHash) return Promise.reject(new Error('The transfer finished but its torrent hash is missing. Try again.'));
		const key = `${owner} ${id}`;
		const running = this.delivering.get(key);
		if (running) return running;
		const run = addToRd(infoHash, account)
			.then(() => this.track({ ...job, rdAdded: true }))
			.finally(() => this.delivering.delete(key));
		this.delivering.set(key, run);
		return run;
	}

	/**
	 * Sends a release TorBox has to the user's Real-Debrid. One transfer per release: one this device already knows, or
	 * one DMM knows from anybody, is joined rather than started again, and still ends in this user's Real-Debrid.
	 * `keys.still`: whether they are still those of the logins, on the same DMM server (LibrarySession.scope).
	 */
	async send(input: SendInput, keys: { rd: string; account: string; tb: string; sponsor: string | null; still: () => boolean }, addToRd: AddToRd): Promise<SendOutcome> {
		await this.load();
		const { account } = keys;
		const owner = ownerOf(account);
		const known = this.jobs.find((job) => job.hash === input.hash.toLowerCase() && job.owner === owner);
		if (known) {
			// Failed, or gone from the service: sent again.
			const job = await this.read(known.id).catch(() => null);
			if (job && job.status !== 'failed') {
				if (job.status === 'completed') {
					await this.deliver(known, job.info_hash, account, addToRd);
					return 'done';
				}
				if (known.adopted) void this.follow(known, account, addToRd);
				return 'started';
			}
		}
		if (!keys.still() || owner !== ownerOf(account)) throw new Error('The accounts or the DMM server changed. Try again.');
		const answer = await callDmm(
			'/api/debrid-uploader/jobs',
			{ method: 'POST', headers: keys.sponsor ? { 'x-dmm-sponsor': keys.sponsor } : {}, json: { hash: input.hash, imdbId: input.imdbId, rdKey: keys.rd, tbKey: keys.tb, sizeBytes: input.sizeBytes, title: input.title, returnPath: input.returnPath } },
			this.fetcher
		);
		const joined = Boolean(answer.duplicate);
		const id = String((joined ? answer.jobId : answer.id) ?? '');
		if (!id) throw new Error('DMM started no transfer. Try again.');
		const tracked: TrackedJob = { id, hash: input.hash.toLowerCase(), createdAt: this.now(), adopted: joined, owner, ...(answer.addedToRd ? { rdAdded: true } : {}) };
		await this.track(tracked);
		if (answer.duplicate === 'completed') {
			await this.deliver(tracked, answer.rewrittenHash, account, addToRd);
			return 'done';
		}
		if (joined) void this.follow(tracked, account, addToRd);
		return 'started';
	}

	/** Waits in the background for a joined job to finish. */
	private async follow(tracked: TrackedJob, account: string, addToRd: AddToRd): Promise<void> {
		const key = `${tracked.owner} ${tracked.id}`;
		if (this.following.has(key)) return;
		this.following.add(key);
		try {
			for (let poll = 0; poll < MAX_POLLS; poll++) {
				await this.wait(POLL_MS);
				// Another DMM server was chosen: it knows nothing of this job, which stays owed.
				if (tracked.owner !== ownerOf(account)) return;
				const job = await this.read(tracked.id).catch(() => null);
				if (job?.status === 'failed') return;
				if (job?.status !== 'completed') continue;
				await this.deliver(tracked, job.info_hash, account, addToRd).catch(() => undefined);
				return;
			}
		} finally {
			this.following.delete(key);
		}
	}

	/** This account's joined jobs that finished while the app was not running, or another account was signed in. */
	async deliverOwed(account: string, addToRd: AddToRd): Promise<void> {
		await this.load();
		const owed = this.jobs.filter((job) => job.owner === ownerOf(account) && job.adopted && !job.rdAdded && this.now() - job.createdAt < OWED_FOR_MS);
		for (const tracked of owed) {
			if (tracked.owner !== ownerOf(account)) return;
			const job = await this.read(tracked.id).catch(() => null);
			if (job?.status === 'completed') await this.deliver(tracked, job.info_hash, account, addToRd).catch(() => undefined);
		}
	}
}

export { DmmError, errorText };
