import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));

import type { DmmFetch } from './dmmCall';
import { canSend, EMPTY_NOTICE, MAX_LENGTH, receiptText, sendNotice } from './takedown';

// Contract of dmm src/pages/api/takedown/index.ts and src/pages/copyright.tsx. Never sent to the live route: a person reads each notice.
const server = (status: number, body: unknown) => vi.fn<DmmFetch>(async () => ({ status, json: async () => body }));

describe('a copyright notice', () => {
	it('is no longer than DMM takes: it drops a longer rights holder and still files the notice', () => {
		expect(MAX_LENGTH).toEqual({ claimantName: 200, claimantEmail: 320, representing: 200, work: 10000, reason: 10000 });
	});

	it('is sent with every field the form of DMM web has', async () => {
		const receipt = { id: 'n1', hashes: 1, releases: 2, hashlists: 0 };
		const fetcher = server(201, receipt);
		const notice = { ...EMPTY_NOTICE, claimantName: 'Ann', claimantEmail: 'ann@example.com', work: 'W', locations: '0'.repeat(40), reason: 'R', goodFaith: true, accurate: true };
		expect(await sendNotice(notice, fetcher)).toEqual(receipt);
		const [url, init] = fetcher.mock.calls[0];
		expect([new URL(url).pathname, init?.method, JSON.parse(init?.body)]).toEqual(['/api/takedown', 'POST', notice]);
		expect(receiptText(receipt)).toContain('1 hash, 2 release names and 0 share pages');
	});

	it('needs both statements, and says what DMM found wrong', async () => {
		expect([canSend(EMPTY_NOTICE), canSend({ ...EMPTY_NOTICE, goodFaith: true }), canSend({ ...EMPTY_NOTICE, goodFaith: true, accurate: true })]).toEqual([false, false, true]);
		await expect(sendNotice(EMPTY_NOTICE, server(400, { error: 'Your name is required.' }))).rejects.toThrow('Your name is required.');
		await expect(sendNotice(EMPTY_NOTICE, server(200, null))).rejects.toThrow('may or may not have arrived');
	});
});
