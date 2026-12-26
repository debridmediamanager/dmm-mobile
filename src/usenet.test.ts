import { describe, expect, it, vi } from 'vitest';
import type { DmmFetch } from './dmmCall';
import { cleanNzb, searchUsenet, sendUsenetToRd, usenetTransfers } from './usenet';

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
