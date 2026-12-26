import { describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
import cdnHistory from './test/fixtures/dmm-history-cdn-2026-12-26.json';
import streamHistory from './test/fixtures/dmm-history-stream-2026-12-26.json';
import torboxHistory from './test/fixtures/dmm-history-tb-2026-12-26.json';
import realDebrid from './test/fixtures/dmm-status-rd-2026-12-26.json';
import torbox from './test/fixtures/dmm-status-tb-2026-12-26.json';
import nodes from './test/fixtures/tb-cdn-nodes-2026-12-26.json';
import { fetchCdnNodes, fetchHistory, fetchStatus, isStale, readRealDebrid, readTorBox, testCdnNode } from './status';

const answer = (data: unknown, status = 200) => ({ status, json: async () => data, arrayBuffer: async () => new ArrayBuffer(1) });
const stream = realDebrid.workingStream;

describe('service status', () => {
	it('reads what DMM measured of Real-Debrid and TorBox', async () => {
		const rd = await fetchStatus('rd', async () => answer(realDebrid));
		expect(rd).toMatchObject({ health: 'up', title: 'Real-Debrid is working' });
		expect(rd.measures.map(({ name, value }) => `${name} ${value}`)).toEqual(['Download servers 24 of 24', 'API 100%', expect.stringMatching(/^Torrentio \d+ of \d+ checks$/)]);
		expect(rd.rows.length).toBeGreaterThan(3);
		const tb = await fetchStatus('tb', async () => answer(torbox));
		expect(tb).toMatchObject({ health: 'up', title: 'TorBox is working' });
	});

	it('grades as DMM web does, at its limits', () => {
		const rd = (rate: number, total = 20) => readRealDebrid({ workingStream: { ...stream, rate, total } }).health;
		expect([rd(0.8), rd(0.79), rd(0.5), rd(0.49), rd(1, 0)]).toEqual(['up', 'degraded', 'degraded', 'down', 'unknown']);
		const tb = (successCount: number, failureCount: number) => readTorBox({ windowHours: 2, lastChecked: null, tbApi: { totalCount: 9999, successCount, failureCount, successRate: successCount / (successCount + failureCount) } }).health;
		expect([tb(95, 5), tb(94, 6), tb(50, 50), tb(49, 51), tb(19, 0)]).toEqual(['up', 'degraded', 'degraded', 'down', 'unknown']);
		expect(readTorBox({ windowHours: 2, lastChecked: null, tbApi: null })).toMatchObject({ health: 'unknown', title: 'Not enough traffic to say' });
	});

	it('names the servers that fail and tells old numbers', () => {
		const status = readRealDebrid({ workingStream: { ...stream, working: 23, failedServers: ['akl1-4.download.real-debrid.com'], lastChecked: 1000 } });
		expect(status.rows[0]).toEqual({ name: 'akl1-4.download.real-debrid.com', health: 'down', value: 'Not answering' });
		expect(isStale(status, 1000 + 2 * 3_600_000)).toBe(false);
		expect(isStale(status, 1001 + 2 * 3_600_000)).toBe(true);
	});

	it('reads hourly, daily and server histories', async () => {
		const asked: string[] = [];
		const history = await fetchHistory('tb', '30d', async (url) => {
			asked.push(url.split('?')[1]);
			return answer(url.includes('torbox-cdn') ? cdnHistory : torboxHistory);
		});
		expect(asked).toEqual(['type=torbox-api&range=30d', 'type=torbox-cdn&range=30d']);
		expect(history.map(({ points }) => points.length)).toEqual([30, 24]);
		expect(history[1].average).toBeGreaterThan(0.9);
		// Below ten checks a region has no verdict.
		expect(history[1].regions).toMatchObject({ hours: 24, list: expect.arrayContaining([{ name: 'Anycast (Cloudflare)', health: 'up', value: '411 ms · 90.7%' }]) });
		expect(history[1].regions?.list).toHaveLength(16);
		expect(history[0].regions).toBeUndefined();
		const [, few] = await fetchHistory('tb', '24h', async () => answer({ data: [], regions: [{ region: 'zafr', okCount: 1, failCount: 0, rate: 1, avgLatencyMs: null }] }));
		expect(few.regions?.list).toEqual([{ name: 'Southern Africa', health: 'unknown', value: '1 check' }]);
		const [servers] = await fetchHistory('rd', '24h', async () => answer(streamHistory));
		expect(servers).toMatchObject({ name: 'Download servers', average: 1 });
	});

	it('refuses an answer it cannot read', async () => {
		await expect(fetchStatus('rd', async () => answer({}))).rejects.toThrow('could not be read');
		await expect(fetchStatus('tb', async () => answer({ error: 'x' }, 500))).rejects.toThrow('x');
	});
});

describe('TorBox servers from this device', () => {
	it("takes one node a region, from DMM's copy when TorBox gives no list", async () => {
		const asked: string[] = [];
		const list = await fetchCdnNodes(async (url) => {
			asked.push(url);
			return url.includes('torbox.app') ? answer({ success: false }) : answer(nodes);
		});
		expect(asked).toHaveLength(2);
		expect(new Set(list.map(({ region }) => region)).size).toBe(list.length);
		expect(list[0]).toMatchObject({ name: 'Central Europe', closest: true });
	});

	it('takes an empty list for no list', async () => {
		expect((await fetchCdnNodes(async (url) => (url.includes('torbox.app') ? answer({ success: true, data: [] }) : answer(nodes)))).length).toBeGreaterThan(5);
		await expect(fetchCdnNodes(async () => answer({ success: true, data: [{}] }))).rejects.toThrow('could not be read');
	});

	it('passes a node only on a partial answer', async () => {
		const node = { region: 'ceur', name: 'Central Europe', url: 'https://node/x', closest: true };
		let clock = 0;
		expect(await testCdnNode(node, async (_url, headers) => { expect(headers).toEqual({ Range: 'bytes=0-0' }); return 206; }, () => (clock += 40))).toMatchObject({ ok: true, value: '40 ms' });
		expect(await testCdnNode(node, async () => 200)).toMatchObject({ ok: false, value: 'HTTP 200' });
		expect(await testCdnNode(node, async () => null)).toMatchObject({ ok: false, value: 'No answer' });
	});

	it('hangs up at the headers of a server that would send the whole file', async () => {
		const aborted = vi.fn();
		class Request {
			readyState = 0;
			status = 0;
			onreadystatechange: (() => void) | null = null;
			onerror: (() => void) | null = null;
			open() {}
			setRequestHeader() {}
			abort() { aborted(); }
			send() { this.readyState = 2; this.status = 200; this.onreadystatechange?.(); }
		}
		vi.stubGlobal('XMLHttpRequest', Request);
		expect(await testCdnNode({ region: 'ceur', name: '', url: 'https://node/x', closest: true })).toMatchObject({ ok: false, value: 'HTTP 200' });
		expect(aborted).toHaveBeenCalledOnce();
		vi.unstubAllGlobals();
	});
});
