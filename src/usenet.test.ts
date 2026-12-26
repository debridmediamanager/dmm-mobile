import { describe, expect, it, vi } from 'vitest';
import type { DmmFetch } from './dmmCall';
import { checkTorBox, cleanNzb, searchUsenet, sendUsenetToRd, takesUsenet, torBoxPlan, usenetTransfers } from './usenet';

const proof = async () => ({ 'x-dmm-app-token': 't', 'x-dmm-app-hash': 'h' });
const dmm = (status: number, body: unknown) => vi.fn<DmmFetch>(async () => ({ status, json: async () => body }));
const job = { id: 'r1', title: 'Show S01', imdbId: 'tt1', rdKey: 'k', oauth: null };

describe('Usenet on DMM', () => {
	it('searches a season with the app\'s proof', async () => {
		const fetcher = dmm(200, { results: [{ id: 'r1', title: 'Show S01', size: 5 }] });
		expect(await searchUsenet({ imdbId: 'tt1', season: 1, title: 'Show & Co' }, proof, fetcher)).toHaveLength(1);
		expect(fetcher.mock.calls[0][0]).toContain('/api/nzb2rd/search?imdbId=tt1&title=Show%20%26%20Co&seasonNum=1');
		expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({ 'x-dmm-app-token': 't' });
	});
	it('shows DMM\'s own words when it refuses', async () => {
		await expect(searchUsenet({ imdbId: 'tt1', title: 'x' }, proof, dmm(503, { error: 'Usenet indexer is not configured' }))).rejects.toThrow('Usenet indexer is not configured');
	});
	it('tells a new transfer from a joined one and one already in the library', async () => {
		expect(await sendUsenetToRd(job, null, dmm(200, { id: 'j', status: 'pending' }))).toBe('started');
		expect(await sendUsenetToRd(job, null, dmm(200, { duplicate: 'in_progress', jobId: 'j' }))).toBe('joined');
		expect(await sendUsenetToRd(job, null, dmm(200, { duplicate: 'completed', added: true }))).toBe('held');
		await expect(sendUsenetToRd(job, null, dmm(200, { duplicate: 'completed', added: false }))).rejects.toThrow('did not take it');
	});
	it('works without the transfer labels', async () => {
		expect((await usenetTransfers(['r1'], 'k', dmm(500, {}))).size).toBe(0);
		expect((await usenetTransfers(['r1'], 'k', dmm(200, { transfers: [{ releaseId: 'r1', status: 'completed', jobId: 'j' }] }))).get('r1')?.status).toBe('completed');
	});
	it('names the cleaned NZB after its release', async () => {
		expect(await cleanNzb({ id: 'r1', title: 'Show: S01/E01' }, proof, async () => new Response('<nzb/>'))).toEqual({ name: 'Show S01E01.nzb', text: '<nzb/>' });
		await expect(cleanNzb({ id: 'r1', title: 'x' }, proof, async () => new Response('{"error":"Gone"}', { status: 410 }))).rejects.toThrow('Gone');
	});
});

describe('TorBox\'s plan', () => {
	const says = (plan: number | null) => vi.fn(async () => plan);
	it('offers a send on Pro, and while the plan is not known', () => {
		expect([0, 1, 2, 3, null].map(takesUsenet)).toEqual([false, false, true, false, true]);
	});
	it('is asked once per login, and again only when TorBox gave no answer', async () => {
		const pro = says(2);
		expect(await Promise.all([torBoxPlan('pro-key', pro), torBoxPlan('pro-key', pro)])).toEqual([2, 2]);
		expect(await torBoxPlan('pro-key', pro)).toBe(2);
		expect(pro).toHaveBeenCalledTimes(1);
		const standard = says(3);
		expect(await torBoxPlan('other-key', standard)).toBe(3);
		expect(standard).toHaveBeenCalledWith('other-key');
		const silent = says(null);
		expect([await torBoxPlan('slow-key', silent), await torBoxPlan('slow-key', silent)]).toEqual([null, null]);
		expect(silent).toHaveBeenCalledTimes(2);
	});
	it('holds back a send on another plan, and lets one through when the plan is unknown', async () => {
		await expect(checkTorBox('essential-key', says(1))).rejects.toThrow('Pro plan only');
		await expect(checkTorBox('unknown-key', says(null))).resolves.toBeUndefined();
		await expect(checkTorBox('pro-key-2', says(2))).resolves.toBeUndefined();
	});
	it('is asked again after a while, and always right before a send', async () => {
		vi.useFakeTimers();
		const ask = vi.fn<(key: string) => Promise<number | null>>().mockResolvedValueOnce(3).mockResolvedValueOnce(2).mockResolvedValueOnce(1);
		expect(await torBoxPlan('changing-key', ask)).toBe(3);
		vi.advanceTimersByTime(10 * 60_000);
		expect(await torBoxPlan('changing-key', ask)).toBe(2);
		await expect(checkTorBox('changing-key', ask)).rejects.toThrow('Pro plan only');
		expect(await torBoxPlan('changing-key', ask)).toBe(1);
		expect(ask).toHaveBeenCalledTimes(3);
		vi.useRealTimers();
	});
	it('sends and asks nothing for the demo login', async () => {
		const ask = says(2);
		await expect(checkTorBox(null, ask)).rejects.toThrow('Connect TorBox');
		expect(await torBoxPlan(null, ask)).toBeNull();
		expect(ask).not.toHaveBeenCalled();
	});
});
