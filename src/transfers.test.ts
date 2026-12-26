import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));

import type { DmmFetch } from './dmmCall';
import { DMM_ORIGIN, OFFICIAL_DMM_ORIGIN, setDmmOrigin } from './tvLink';
import { canRemove, canRetry, canSendToRd, deleteTransfer, fetchTransfers, pageOf, TransferTracker, uploadNzb, type TransferRow } from './transfers';
import { describeTransfer } from './web/utils/transferPhase';

// Contracts from dmm 04ee3a5d: src/pages/api/{transfers,debrid-uploader/jobs,nzb2rd/upload}.ts and their tests. Never seen signed in.
const HASH = 'a'.repeat(40);
const REWRITTEN = 'b'.repeat(40);
const row = (over: Partial<TransferRow> = {}): TransferRow => ({ source: 'debrid', id: 'job-1', status: 'failed', createdAt: 1700000000000, hash: HASH, imdbId: 'tt0133093', ...over });

interface Call {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: any;
}
function server(answer: (call: Call) => [status: number, body: unknown]) {
	const calls: Call[] = [];
	const fetcher: DmmFetch = async (url, init) => {
		const call = { url: url.replace(/^https?:\/\/[^/]+/, ''), method: init?.method ?? 'GET', headers: init?.headers ?? {}, body: init?.body ? JSON.parse(init.body) : undefined };
		calls.push(call);
		const [status, body] = answer(call);
		return { status, json: async () => body };
	};
	return { calls, fetcher };
}
const memory = (text: string | null = null) => ({ text, read: async () => text, write: async function (next: string) { this.text = next; } });
const keys = { rd: 'rd-key', account: '7', tb: 'tb-key', sponsor: null, still: () => true };
const owner = `${DMM_ORIGIN} 7`;
const input = { hash: HASH.toUpperCase(), imdbId: 'tt0133093', title: 'The Matrix' };
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the list', () => {
	it('sends the key as a header, never in the address, and pages by cursor', async () => {
		const { calls, fetcher } = server(() => [200, { transfers: [row()], degraded: ['nzb2rd'], next: 'nzb2rd.200' }]);
		expect(await fetchTransfers('rd-key', 'nzb2rd.100_debrid-1a2b.3', fetcher)).toMatchObject({ degraded: ['nzb2rd'], next: 'nzb2rd.200' });
		expect(calls[0]).toMatchObject({ url: '/api/transfers?cursor=nzb2rd.100_debrid-1a2b.3', headers: { 'x-rd-api-key': 'rd-key' } });
		expect(calls[0].url).not.toContain('rd-key');
	});

	it("says what DMM said when it refuses", async () => {
		await expect(fetchTransfers('x', null, server(() => [401, { error: 'x-rd-api-key required' }]).fetcher)).rejects.toThrow('x-rd-api-key required');
		await expect(fetchTransfers('x', null, server(() => [502, null]).fetcher)).rejects.toThrow('DMM answered 502.');
	});

	it('clears a job at the service that runs it, with proof of whose it is', async () => {
		const { calls, fetcher } = server(() => [200, {}]);
		await deleteTransfer(row(), 'rd-key', fetcher);
		await deleteTransfer(row({ source: 'nzb2rd', id: 'n/1', releaseId: 'rel 1' }), 'rd-key', fetcher);
		expect(calls.map(({ method, url, headers }) => [method, url, headers['x-rd-api-key']])).toEqual([['DELETE', '/api/debrid-uploader/jobs/job-1', 'rd-key'], ['DELETE', '/api/nzb2rd/jobs/n%2F1?releaseId=rel%201', 'rd-key']]);
	});

	it('reads a job in the words of DMM web', () => {
		expect(describeTransfer('debrid', { status: 'uploading', status_message: 'RD: downloading 42% @ 11.6 MB/s' })).toMatchObject({ label: 'Real-Debrid downloading', step: 4, percent: 57 });
	});
});

describe('who may do what', () => {
	it('retries a failed TorBox transfer until a newer one of the release is listed', () => {
		expect(canRetry(row(), [row()], true)).toBe(true);
		expect(canRetry(row(), [row()], false)).toBe(false);
		expect(canRetry(row(), [row(), row({ id: 'job-2', status: 'uploading', createdAt: 1700000000001 })], true)).toBe(false);
		expect(canRetry(row({ source: 'nzb2rd' }), [], true)).toBe(false);
		expect(canRetry(row({ status: 'completed' }), [], true)).toBe(false);
		expect(canRetry(row({ imdbId: undefined }), [], true)).toBe(false);
	});

	it("leaves somebody else's job alone", () => {
		expect(canRemove(row())).toBe(true);
		expect(canRemove(row({ joined: true }))).toBe(false);
	});

	it('sends only TorBox rows with a real hash, to a connected Real-Debrid', () => {
		expect(canSendToRd({ provider: 'tb', hash: HASH }, ['rd', 'tb'])).toBe(true);
		expect(canSendToRd({ provider: 'ad', hash: HASH }, ['rd', 'tb', 'ad'])).toBe(false);
		expect(canSendToRd({ provider: 'tb', hash: HASH }, ['tb'])).toBe(false);
		expect(canSendToRd({ provider: 'tb', hash: 'usenet:12' }, ['rd', 'tb'])).toBe(false);
	});

	it('names the DMM page a release belongs to', () => {
		expect([pageOf('movie', 'tt1'), pageOf('tv', 'tt1', 3), pageOf('tv', 'tt1')]).toEqual(['/movie/tt1', '/show/tt1/3', undefined]);
	});
});

describe('sending to Real-Debrid', () => {
	it("starts a job with the user's own keys and leaves the delivery to the service", async () => {
		const { calls, fetcher } = server(() => [200, { id: 'job-9', status: 'pending' }]);
		const add = vi.fn(async () => undefined);
		const store = memory();
		expect(await new TransferTracker(store, fetcher).send(input, { ...keys, sponsor: 'signed' }, add)).toBe('started');
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/debrid-uploader/jobs', headers: { 'x-dmm-sponsor': 'signed' }, body: { rdKey: 'rd-key', tbKey: 'tb-key', imdbId: 'tt0133093' } });
		expect(add).not.toHaveBeenCalled();
		// No key is kept with the job.
		expect(store.text).not.toContain('key');
	});

	it('adds a transfer somebody already finished, unless DMM did', async () => {
		const add = vi.fn(async () => undefined);
		const duplicate = { duplicate: 'completed', rewrittenHash: REWRITTEN, jobId: 'job-2' };
		expect(await new TransferTracker(memory(), server(() => [200, { ...duplicate, addedToRd: true }]).fetcher).send(input, keys, add)).toBe('done');
		expect(add).not.toHaveBeenCalled();
		expect(await new TransferTracker(memory(), server(() => [200, { ...duplicate, addedToRd: false }]).fetcher).send(input, keys, add)).toBe('done');
		expect(add).toHaveBeenCalledWith(REWRITTEN, '7');
	});

	it('waits for a joined transfer and adds it once, however many callers see it finish', async () => {
		let status = 'uploading';
		const { fetcher } = server(({ method }) => (method === 'POST' ? [200, { duplicate: 'in_progress', rewrittenHash: null, jobId: 'job-3' }] : [200, { id: 'job-3', status, info_hash: REWRITTEN }]));
		const ticks: (() => void)[] = [];
		let added = () => undefined as void;
		const add = vi.fn(() => new Promise<void>((resolve) => (added = resolve)));
		const tracker = new TransferTracker(memory(), fetcher, () => new Promise<void>((resolve) => ticks.push(resolve)));
		expect(await tracker.send(input, keys, add)).toBe('started');
		ticks.shift()!();
		await settled();
		expect(add).not.toHaveBeenCalled();
		status = 'completed';
		ticks.shift()!();
		const owed = tracker.deliverOwed('7', add);
		await settled();
		added();
		await owed;
		await tracker.deliverOwed('7', add);
		expect(add).toHaveBeenCalledTimes(1);
	});

	it('joins the transfer this device already started, and sends again one that failed or is gone', async () => {
		const stored = JSON.stringify([{ id: 'job-1', hash: HASH, createdAt: 1, adopted: false, owner }]);
		const run = async (status: string, code = 200) => {
			const { calls, fetcher } = server(({ method }) => (method === 'POST' ? [200, { id: 'job-2', status: 'pending' }] : [code, { id: 'job-1', status }]));
			const outcome = await new TransferTracker(memory(stored), fetcher).send(input, keys, async () => undefined);
			return [outcome, calls.filter((call) => call.method === 'POST').length];
		};
		expect(await run('uploading')).toEqual(['started', 0]);
		expect(await run('completed')).toEqual(['done', 0]);
		expect(await run('failed')).toEqual(['started', 1]);
		expect(await run('', 404)).toEqual(['started', 1]);
	});

	it('delivers a joined transfer that finished while the app was closed, not one it started or an old one', async () => {
		const now = Date.parse('2026-12-26T12:00:00Z');
		const jobs = [{ id: 'mine', adopted: false, createdAt: now }, { id: 'joined', adopted: true, createdAt: now - 3600_000 }, { id: 'old', adopted: true, createdAt: now - 30 * 24 * 3600_000 }, { id: 'had', adopted: true, rdAdded: true, createdAt: now }];
		const { calls, fetcher } = server(() => [200, { status: 'completed', info_hash: REWRITTEN }]);
		const add = vi.fn(async () => undefined);
		await new TransferTracker(memory(JSON.stringify(jobs.map((job) => ({ ...job, hash: HASH, owner })))), fetcher, undefined, () => now).deliverOwed('7', add);
		expect(calls.map((call) => call.url)).toEqual(['/api/debrid-uploader/jobs/joined']);
		expect(add).toHaveBeenCalledTimes(1);
	});

	describe('for the Real-Debrid account it was asked for', () => {
		const joined = { duplicate: 'in_progress', rewrittenHash: null, jobId: 'job-3' };
		const done = () => server(({ method }) => (method === 'POST' ? [200, joined] : [200, { id: 'job-3', status: 'completed', info_hash: REWRITTEN }]));
		/** Real-Debrid as signed in now: it takes nothing meant for another account. */
		const library = () => {
			const rd = { account: '7', added: [] as string[] };
			return { rd, add: async (hash: string, account: string) => {
				if (account !== rd.account) throw new Error('another account');
				rd.added.push(`${rd.account} ${hash}`);
			} };
		};

		it('waits for that account when another is signed in as it finishes, after a restart too', async () => {
			const { rd, add } = library();
			const store = memory();
			const ticks: (() => void)[] = [];
			const tracker = new TransferTracker(store, done().fetcher, () => new Promise<void>((resolve) => ticks.push(resolve)));
			await tracker.send(input, keys, add);
			rd.account = '8';
			ticks.shift()!();
			await settled();
			await tracker.deliverOwed('8', add);
			const { calls, fetcher } = done();
			const again = new TransferTracker(memory(store.text), fetcher);
			await again.deliverOwed('8', add);
			expect([rd.added, calls]).toEqual([[], []]);
			rd.account = '7';
			await again.deliverOwed('7', add);
			await again.deliverOwed('7', add);
			expect(rd.added).toEqual([`7 ${REWRITTEN}`]);
		});

		it('gives each account its own when both join the same transfer', async () => {
			const { rd, add } = library();
			const { calls, fetcher } = done();
			const tracker = new TransferTracker(memory(), fetcher, () => new Promise(() => undefined));
			await tracker.send(input, keys, add);
			rd.account = '8';
			await tracker.send(input, { ...keys, rd: 'other-key', account: '8' }, add);
			expect(calls.filter((call) => call.method === 'POST').map((call) => call.body.rdKey)).toEqual(['rd-key', 'other-key']);
			await tracker.deliverOwed('8', add);
			rd.account = '7';
			await tracker.deliverOwed('7', add);
			expect(rd.added).toEqual([`8 ${REWRITTEN}`, `7 ${REWRITTEN}`]);
		});

		it('sends no key once the server or the login changed', async () => {
			const stored = JSON.stringify([{ id: 'job-1', hash: HASH, createdAt: 1, adopted: false, owner }]);
			const start = (change: () => void, still = () => true) => {
				const { calls, fetcher } = server(({ method }) => {
					if (method !== 'POST') change();
					return method === 'POST' ? [200, { id: 'job-2' }] : [404, null];
				});
				return { calls, outcome: new TransferTracker(memory(stored), fetcher).send(input, { ...keys, still }, async () => undefined) };
			};
			try {
				const moved = start(() => setDmmOrigin('http://192.168.1.5:3000'));
				await expect(moved.outcome).rejects.toThrow('changed');
				expect(moved.calls.map((call) => call.method)).toEqual(['GET']);
			} finally {
				setDmmOrigin(OFFICIAL_DMM_ORIGIN);
			}
			let signedIn = true;
			const left = start(() => (signedIn = false), () => signedIn);
			await expect(left.outcome).rejects.toThrow('changed');
			expect(left.calls.map((call) => call.method)).toEqual(['GET']);
		});

		it('leaves the jobs of one DMM server alone on another', async () => {
			const { rd, add } = library();
			const { calls, fetcher } = done();
			const ticks: (() => void)[] = [];
			const tracker = new TransferTracker(memory(), fetcher, () => new Promise<void>((resolve) => ticks.push(resolve)));
			await tracker.send(input, keys, add);
			setDmmOrigin('http://192.168.1.5:3000');
			try {
				ticks.shift()!();
				await settled();
				await tracker.deliverOwed('7', add);
				expect([rd.added, calls.length]).toEqual([[], 1]);
			} finally {
				setDmmOrigin(OFFICIAL_DMM_ORIGIN);
			}
			await tracker.deliverOwed('7', add);
			expect(rd.added).toHaveLength(1);
		});
	});

	it('passes on why DMM would not start it', async () => {
		await expect(new TransferTracker(memory(), server(() => [413, { error: 'too large to transfer' }]).fetcher).send(input, keys, async () => undefined)).rejects.toThrow('too large to transfer');
	});
});

it("shows DMM's refusal of the app's own NZB upload", async () => {
	await expect(uploadNzb({ nzbText: '<nzb/>', name: 'a.nzb', rdKey: 'k' }, null, server(() => [403, { error: 'This endpoint serves DMM pages only' }]).fetcher)).rejects.toMatchObject({ status: 403, message: 'This endpoint serves DMM pages only' });
});
