import { expect, it, vi } from 'vitest';
import type { LibraryItem } from './model';
import { PmHashes } from './pmHashes';

// Premiumize's own answer for a transfer the app added, 2026-12-26.
const MAGNET = 'magnet:?xt=urn:btih:432657c77bc96e9aa558b059b207911b6e22412b&dn=Big+Buck+Bunny+(2008)+1080p+60fps';
const item = (id: string) => ({ id, provider: 'pm', hash: '' }) as LibraryItem;
const answer = (status: number, location: string | null = null) => ({ status, headers: { get: () => location } });

it("reads a transfer's hash from its source, once for good", async () => {
	const ask = vi.fn(async (_url: string, _init: RequestInit) => answer(302, MAGNET));
	let saved = '';
	const store = { read: async () => saved || null, write: async (text: string) => void (saved = text) };
	const hashes = new PmHashes(ask);
	hashes.store = store;
	const rows = await hashes.fill([item('pm:t:67RalMd4WY0LPdvGmdPJRQ'), item('pm:f:folder')], 'key');
	expect(rows.map((row) => row.hash)).toEqual(['432657c77bc96e9aa558b059b207911b6e22412b', '']);
	expect(ask).toHaveBeenCalledWith('https://www.premiumize.me/api/job/src?id=67RalMd4WY0LPdvGmdPJRQ', expect.objectContaining({ redirect: 'manual', headers: { Authorization: 'Bearer key' } }));
	const later = new PmHashes(ask);
	later.store = store;
	expect((await later.fill([item('pm:t:67RalMd4WY0LPdvGmdPJRQ')], 'key'))[0].hash).toMatch(/^4326/);
	expect(ask).toHaveBeenCalledOnce();
});

it('asks again after a failure, but not about a transfer made from a file', async () => {
	const ask = vi.fn<(url: string, init: RequestInit) => Promise<ReturnType<typeof answer>>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(answer(500)).mockResolvedValue(answer(200));
	const hashes = new PmHashes(ask);
	for (let n = 0; n < 5; n++) expect((await hashes.fill([item('pm:t:a')], 'key'))[0].hash).toBe('');
	expect(ask).toHaveBeenCalledTimes(3);
});

it('knows what the app itself added without asking', async () => {
	const ask = vi.fn();
	const hashes = new PmHashes(ask);
	await hashes.learn('new', 'A'.repeat(40));
	expect((await hashes.fill([item('pm:t:new')], 'key'))[0].hash).toBe('a'.repeat(40));
	expect(ask).not.toHaveBeenCalled();
});

it('remembers a transfer made from a web link, so the magnets behind it get their turn', async () => {
	const ask = vi.fn(async (url: string, _init: RequestInit) => answer(302, url.endsWith('magnet') ? MAGNET : 'https://example.org/file.bin'));
	const hashes = new PmHashes(ask);
	const rows = [...Array.from({ length: 200 }, (_, n) => item(`pm:t:link${n}`)), item('pm:t:magnet')];
	await hashes.fill(rows, 'key');
	expect((await hashes.fill(rows, 'key'))[200].hash).toMatch(/^4326/);
	await hashes.fill(rows, 'key');
	expect(ask).toHaveBeenCalledTimes(201);
});

it('asks about the rest before it asks again about one that failed', async () => {
	const ask = vi.fn(async (url: string, _init: RequestInit) => (url.endsWith('magnet') ? answer(302, MAGNET) : answer(404)));
	const hashes = new PmHashes(ask);
	const rows = [...Array.from({ length: 200 }, (_, n) => item(`pm:t:gone${n}`)), item('pm:t:magnet')];
	await hashes.fill(rows, 'key');
	expect((await hashes.fill(rows, 'key'))[200].hash).toMatch(/^4326/);
});

it.each([401, 429])('stops at a %i and leaves Premiumize alone for a minute', async (status) => {
	vi.useFakeTimers();
	try {
		const ask = vi.fn(async (_url: string, _init: RequestInit) => answer(status));
		const hashes = new PmHashes(ask);
		const rows = Array.from({ length: 100 }, (_, n) => item(`pm:t:${n}`));
		await hashes.fill(rows, 'key');
		await hashes.fill(rows, 'key');
		// What was under way when the first refusal came.
		expect(ask).toHaveBeenCalledTimes(8);
		vi.advanceTimersByTime(61_000);
		await hashes.fill(rows, 'key');
		expect(ask).toHaveBeenCalledTimes(16);
	} finally {
		vi.useRealTimers();
	}
});
