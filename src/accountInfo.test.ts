import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));
vi.mock('expo-file-system', () => ({ File: class {}, Paths: {} }));

import { accountInfo, expiryWarning, fetchAccountInfo } from './accountInfo';
import tbFree from './test/fixtures/tb-user-me-free-plan-2026-11-09.json';
import putioTrial from './test/fixtures/putio/recorded-paid-2026-11-15.json';
import putioUnpaid from './test/fixtures/putio/recorded-2026-11-15.json';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const DAY = 86_400_000;
const lines = (...args: Parameters<typeof accountInfo>) => accountInfo(args[0], args[1], NOW).facts.map(({ label, value }) => `${label}: ${value}`);
afterEach(() => vi.unstubAllGlobals());

// Shapes from dmm 04ee3a5d: src/components/ServiceCard.test.tsx and src/test/fixtures/torbox/user-me-standard-plan-2026-09-24.json.
const RD = { id: 1, username: 'rd-user', email: 'rd@example.com', points: 1200, locale: 'en', avatar: '', type: 'premium', premium: 172_800, expiration: '2026-12-28T12:00:00.000Z' };
const PM = { customer_id: '100000002', premium_until: (NOW + 10 * DAY) / 1000, limit_used: 0.0381, space_used: 276_445_467, booster_points: 0 };

describe('what an account says of itself', () => {
	it('counts Real-Debrid and Debrid-Link premium from the seconds left', () => {
		expect(lines('rd', RD)).toEqual(['Premium: Until Dec 28, 2026 (2 days left)', 'Points: 1,200']);
		expect(lines('rd', { ...RD, type: 'free', premium: 0, expiration: '2026-12-01T12:00:00.000Z' })).toEqual(['Premium: Ended Dec 1, 2026', 'Points: 1,200']);
		expect(lines('dl', { username: 'u', accountType: 1, premiumLeft: 3_628_800, pts: 305 })).toEqual(['Premium: Until Feb 6, 2027 (42 days left)', 'Points: 305']);
	});

	it('reads the dates the others give', () => {
		expect(lines('ad', { isPremium: true, premiumUntil: (NOW + DAY) / 1000, fidelityPoints: 12 })).toEqual(['Premium: Until Dec 27, 2026 (1 day left)', 'Points: 12']);
		expect(lines('ad', { isPremium: false, premiumUntil: 0, fidelityPoints: 0 })).toEqual(['Premium: None', 'Points: 0']);
		expect(lines('oc', { is_premium: true, expiration_date: '2027-10-02', can_download: true })[0]).toMatch(/^Premium: Until Oct 2, 2027 \(\d+ days left\)$/);
	});

	it("shows Premiumize's fair use as points of its pool", () => {
		expect(lines('pm', PM)).toEqual(['Premium: Until Jan 5, 2027 (10 days left)', 'Fair use: 38.1 of 1000 points (3.81%)', expect.stringMatching(/^Cloud storage: .+ of 1 TB$/), 'Booster points: 0']);
	});

	it("names TorBox's plan, and a cooldown only while it runs", () => {
		const paid = { plan: 2, total_downloaded: 169, premium_expires_at: '2033-01-15T18:27:05Z', cooldown_until: '2026-09-18T22:26:43Z' };
		expect(lines('tb', paid)).toEqual(['Plan: Pro', expect.stringContaining('Premium: Until Jan 15, 2033'), 'Downloads: 169 torrents']);
		expect(lines('tb', { ...paid, cooldown_until: '2026-12-28T12:00:00Z' }).at(-1)).toBe('Cooldown until: Dec 28, 2026');
		expect(lines('tb', tbFree.data).slice(0, 2)).toEqual(['Plan: Free', 'Premium: Ended Sep 25, 2026']);
	});

	it("shows put.io's plan and storage, trash included", () => {
		expect(lines('pt', putioTrial['account-info-trial'].body.info)).toEqual(['Plan: Active', 'Storage: 0 B of 100.0 GB used, 100.0 GB free', expect.stringContaining('counted in the storage used')]);
		expect(lines('pt', putioUnpaid['account-info-unpaid'].body.info)[0]).toBe('Plan: No active plan');
	});

	it('reads it with one request that changes nothing', async () => {
		const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ status: 'success', data: { user: { isPremium: true, premiumUntil: 4_000_000_000, fidelityPoints: 7 } } }), { status: 200, headers: { 'content-type': 'application/json' } }));
		vi.stubGlobal('fetch', fetchMock);
		expect((await fetchAccountInfo('ad', 'key')).facts.at(-1)).toEqual({ label: 'Points', value: '7' });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/user$/);
	});
});

describe("Real-Debrid's expiry warning", () => {
	const store = (text: string | null = null) => {
		const kept = { text, read: async () => kept.text, write: async (next: string) => void (kept.text = next) };
		return kept;
	};
	const left = (days: number) => vi.fn(async () => accountInfo('rd', { ...RD, premium: days * 86_400 }, NOW));

	it('comes from a week before, once a day', async () => {
		const kept = store();
		expect(await expiryWarning('key', kept, left(8), NOW)).toBeNull();
		expect(await expiryWarning('key', kept, left(7), NOW)).toEqual({ title: 'Premium expiring soon', message: 'Your Real-Debrid premium subscription will expire in 7 days.' });
		const again = left(7);
		expect(await expiryWarning('key', kept, again, NOW + DAY / 2)).toBeNull();
		expect(again).not.toHaveBeenCalled();
		expect((await expiryWarning('key', kept, left(1), NOW + DAY))?.message).toContain('in 1 day.');
	});

	it('asks nothing for the demo, and says nothing of an account without premium', async () => {
		const read = left(1);
		expect(await expiryWarning(null, store(), read, NOW)).toBeNull();
		expect(read).not.toHaveBeenCalled();
		expect(await expiryWarning('key', store(), left(0), NOW)).toBeNull();
	});
});
