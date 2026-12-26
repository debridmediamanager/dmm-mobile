import { expect, it, vi } from 'vitest';
vi.mock('./searchToken', () => ({ searchToken: { get: async () => ['token', 'hash'] } }));
import { dmmCall, LoginChanged, whileSame } from './dmmCall';
import { reportMany } from './releaseReports';

it('asks before every request of a job, and says what stopped it', async () => {
	let same = true;
	const send = vi.fn(async (_path: string, _init?: RequestInit) => new Response('{"success":true,"reported":100}'));
	const hashes = Array.from({ length: 150 }, (_, n) => String(n));
	// The account is left in the pause between two batches: the first one landed, the second is not sent.
	expect(await reportMany(hashes, 'tt1', 'porn', { rd: 'k' }, whileSame(() => same, send), async () => void (same = false))).toBe(100);
	expect(send).toHaveBeenCalledTimes(1);
	await expect(dmmCall('/x', 'Testing', {}, whileSame(() => same, async () => ({ status: 200, json: async () => ({}) })))).rejects.toThrow(LoginChanged);
});
