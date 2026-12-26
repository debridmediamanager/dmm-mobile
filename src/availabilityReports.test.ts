import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ becomesReady: vi.fn(), ad: vi.fn(), token: vi.fn() }));
vi.mock('./cachedAdd', () => ({ becomesReady: api.becomesReady }));
vi.mock('./providerApi', async () => ({ providerCall: { ad: api.ad }, flattenAdFiles: () => [{ id: 'B/a.mkv', name: 'B/a.mkv', size: 3, link: 'https://alldebrid.com/f/1' }] }));
vi.mock('./searchToken', () => ({ searchToken: { get: api.token }, appTokenHeaders: async () => ({ 'x-dmm-app-token': 'token' }) }));
import { DEMO_KEY } from './demo';
import { reportAdd, reportCached, reportUncached } from './availabilityReports';

const HASH = 'A'.repeat(40);
const release = { hash: HASH, imdbId: 'tt1', token: 'key', still: () => true };
const proof = { dmmProblemKey: 'token', solution: 'hash' };
const dmm = () => {
	const sent: [string, Record<string, unknown>][] = [];
	return { sent, post: vi.fn(async (path: string, init?: RequestInit) => (sent.push([path, JSON.parse(String(init?.body))]), new Response('{}'))) };
};
beforeEach(() => {
	api.token.mockResolvedValue(['token', 'hash']);
	api.ad.mockImplementation(async (_token: string, path: string) => ({ magnets: path === 'magnet/files' ? [{ files: [{}] }] : { filename: 'B', size: 3, statusCode: 4, completionDate: 9 } }));
});
afterEach(() => void vi.resetAllMocks());

it('tells DMM what turned out cached, as its pages do', async () => {
	const { sent, post } = dmm();
	await reportCached({ ...release, provider: 'rd', id: 'rd:X' }, post);
	await reportCached({ ...release, provider: 'dl', id: 'dl:X' }, post);
	await reportCached({ ...release, provider: 'ad', id: 'ad:7' }, post);
	const hash = HASH.toLowerCase();
	expect(sent).toEqual([
		['/api/availability', { rdKey: 'key', torrentId: 'X', imdbId: 'tt1', ...proof }],
		['/api/availability/dl', { hash, imdbId: 'tt1', ...proof }],
		['/api/availability/ad', { hash, imdbId: 'tt1', filename: 'B', size: 3, status: 'Ready', statusCode: 4, completionDate: 9, files: [{ n: 'B/a.mkv', s: 3, l: 'https://alldebrid.com/f/1' }], ...proof }],
	]);
});

it('tells DMM what was marked cached and is not', async () => {
	const { sent, post } = dmm();
	await reportUncached({ ...release, provider: 'rd', id: 'rd:X' }, post);
	await reportUncached({ ...release, provider: 'dl', id: null }, post);
	await reportUncached({ ...release, provider: 'ad', id: 'ad:7' }, post);
	const hash = HASH.toLowerCase();
	expect(sent.map(([path, body]) => [path, body.hash, body.torrentId, body.status])).toEqual([
		['/api/availability/remove', hash, 'X', undefined],
		['/api/availability/dl/remove', hash, undefined, undefined],
		['/api/availability/ad', hash, undefined, 'Not instant'],
	]);
});

it('says nothing of what DMM keeps no table for, or has no IMDb title for', async () => {
	const { post } = dmm();
	for (const provider of ['tb', 'pm', 'oc'] as const) {
		await reportCached({ ...release, provider, id: 'x' }, post);
		await reportUncached({ ...release, provider, id: 'x' }, post);
	}
	await reportCached({ ...release, provider: 'rd', id: 'rd:X', imdbId: 'anime:x' }, post);
	// Nor of the demo library.
	await reportCached({ ...release, provider: 'rd', id: 'rd:X', token: DEMO_KEY }, post);
	await reportUncached({ ...release, provider: 'rd', id: 'rd:X', token: DEMO_KEY }, post);
	expect(api.token).not.toHaveBeenCalled();
	expect(post).not.toHaveBeenCalled();
});

it('never fails or holds up an add', async () => {
	const { post } = dmm();
	api.token.mockRejectedValue(new Error('This DMM server does not offer release search to apps yet.'));
	await expect(reportCached({ ...release, provider: 'rd', id: 'rd:X' }, post)).resolves.toBeUndefined();
	expect(post).not.toHaveBeenCalled();
	vi.useFakeTimers();
	try {
		api.token.mockReturnValue(new Promise(() => undefined));
		const told = reportUncached({ ...release, provider: 'rd', id: 'rd:X' }, post);
		await vi.advanceTimersByTimeAsync(5_000);
		await expect(told).resolves.toBeUndefined();
	} finally {
		vi.useRealTimers();
	}
});

it('waits to see how an ordinary add turned out, and calls it uncached only when DMM said otherwise', async () => {
	const { sent, post } = dmm();
	api.becomesReady.mockResolvedValueOnce(true).mockResolvedValue(false);
	await reportAdd({ ...release, provider: 'rd', id: 'rd:X' }, undefined, false, post);
	await reportAdd({ ...release, provider: 'rd', id: 'rd:X' }, undefined, false, post);
	await reportAdd({ ...release, provider: 'rd', id: 'rd:X' }, undefined, true, post);
	api.becomesReady.mockRejectedValue(new Error('rate limited'));
	await reportAdd({ ...release, provider: 'rd', id: 'rd:X' }, undefined, true, post);
	expect(sent.map(([path]) => path)).toEqual(['/api/availability', '/api/availability/remove']);
});

it('drops a report once the login it was made with is gone', async () => {
	const { post } = dmm();
	let signedIn = true;
	const mine = { ...release, provider: 'rd' as const, id: 'rd:X', still: () => signedIn };
	api.becomesReady.mockImplementation(async () => !(signedIn = false));
	await reportAdd(mine, undefined, true, post);
	signedIn = true;
	// Or while DMM hands out the token for it.
	api.token.mockImplementation(async () => ((signedIn = false), ['token', 'hash']));
	await reportUncached(mine, post);
	expect(post).not.toHaveBeenCalled();
	// Nor is the provider asked anything more with it.
	vi.clearAllMocks();
	const gone = { ...release, still: () => false };
	await reportAdd({ ...gone, provider: 'rd', id: 'rd:X' }, undefined, true, post);
	await reportCached({ ...gone, provider: 'ad', id: 'ad:7' }, post);
	expect(api.becomesReady).not.toHaveBeenCalled();
	expect(api.ad).not.toHaveBeenCalled();
});

it('gives up a report that takes too long, and sends nothing after', async () => {
	vi.useFakeTimers();
	try {
		const { post } = dmm();
		let mint!: (token: string[]) => void;
		api.token.mockReturnValueOnce(new Promise((resolve) => (mint = resolve)));
		const late = reportCached({ ...release, provider: 'rd', id: 'rd:X' }, post);
		await vi.advanceTimersByTimeAsync(5_000);
		await late;
		mint(['token', 'hash']);
		await vi.advanceTimersByTimeAsync(10);
		expect(post).not.toHaveBeenCalled();
		const hanging = vi.fn((_path: string, _init?: RequestInit) => new Promise<Response>(() => undefined));
		const stuck = reportCached({ ...release, provider: 'rd', id: 'rd:X' }, hanging);
		await vi.advanceTimersByTimeAsync(5_000);
		await stuck;
		expect(hanging.mock.calls[0][1]?.signal?.aborted).toBe(true);
	} finally {
		vi.useRealTimers();
	}
});
