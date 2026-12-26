import { dmmCall, http, type Http } from './dmmCall';
import { DMM_ORIGIN } from './tvLink';

/** DMM web's "Is Real-Debrid / TorBox down or just me?" pages: what DMM measures, and what this device reaches. */
export type StatusService = 'rd' | 'tb';
export type Health = 'up' | 'degraded' | 'down' | 'unknown';
export interface Measure {
	name: string;
	health: Health;
	value: string;
	detail?: string;
}
export interface ServiceStatus {
	health: Health;
	title: string;
	measures: Measure[];
	/** Failed servers, or how each API call is doing. */
	rows: { name: string; health: Health; value: string }[];
	checkedAt: number | null;
}
const graded = (rate: number, up: number, degraded: number): Health => (rate >= up ? 'up' : rate >= degraded ? 'degraded' : 'down');
const percent = (rate: number): string => `${Math.round(rate * 100)}%`;
const WORDS: Record<Health, string> = { up: 'is working', degraded: 'has problems', down: 'is down', unknown: 'has no recent checks' };
const FRESH = 2 * 60 * 60_000;

interface ApiStats {
	totalCount: number;
	successCount: number;
	failureCount: number;
	successRate: number;
	byOperation?: Record<string, { operation: string; successCount: number; failureCount: number; successRate: number }>;
}
interface RealDebridStats {
	workingStream: { total: number; working: number; rate: number; lastChecked: number | null; avgLatencyMs?: number | null; failedServers?: string[] };
	rdApi?: ApiStats | null;
	torrentio?: { recentChecks?: { ok: boolean }[] } | null;
}
/** DMM counts a server error as a failure and leaves out what a user's own key or request caused. */
const answered = (api: ApiStats | null | undefined): number => (api ? api.successCount + api.failureCount : 0);
const operations = (api: ApiStats | null | undefined): ServiceStatus['rows'] =>
	Object.values(api?.byOperation ?? {}).flatMap((row) => (row.successCount + row.failureCount > 0 ? [{ name: row.operation, health: graded(row.successRate, 0.95, 0.8), value: percent(row.successRate) }] : []));

export function readRealDebrid({ workingStream: stream, rdApi, torrentio }: RealDebridStats): ServiceStatus {
	const health = stream.total === 0 ? 'unknown' : graded(stream.rate, 0.8, 0.5);
	const checks = torrentio?.recentChecks ?? [];
	const passed = checks.filter(({ ok }) => ok).length;
	return {
		health,
		title: `Real-Debrid ${WORDS[health]}`,
		measures: [
			{ name: 'Download servers', health, value: `${stream.working} of ${stream.total}`, ...(stream.avgLatencyMs ? { detail: `${Math.round(stream.avgLatencyMs)} ms on average` } : {}) },
			answered(rdApi) ? { name: 'API', health: graded(rdApi!.successRate, 0.95, 0.8), value: percent(rdApi!.successRate), detail: `${rdApi!.totalCount.toLocaleString('en-US')} calls by DMM users` } : { name: 'API', health: 'unknown', value: 'No calls' },
			checks.length ? { name: 'Torrentio', health: graded(passed / checks.length, 0.8, 0.4), value: `${passed} of ${checks.length} checks` } : { name: 'Torrentio', health: 'unknown', value: 'No checks' },
		],
		rows: [...(stream.failedServers ?? []).map((name) => ({ name, health: 'down' as const, value: 'Not answering' })), ...operations(rdApi)],
		checkedAt: stream.lastChecked,
	};
}

/** Fewer calls than this say nothing about TorBox. */
const MIN_CALLS = 20;
export function readTorBox({ tbApi, windowHours, lastChecked }: { tbApi: ApiStats | null; windowHours: number; lastChecked: number | null }): ServiceStatus {
	const calls = answered(tbApi);
	const health = calls < MIN_CALLS ? 'unknown' : graded(tbApi!.successRate, 0.95, 0.5);
	return {
		health,
		title: health === 'unknown' ? 'Not enough traffic to say' : `TorBox ${WORDS[health]}`,
		measures: [{ name: 'API', health, value: calls ? percent(tbApi!.successRate) : 'No calls', detail: `${calls.toLocaleString('en-US')} calls by DMM users in ${windowHours} hours` }],
		rows: operations(tbApi),
		checkedAt: lastChecked,
	};
}
/** Two hours without a new measurement: the numbers may no longer hold. */
export const isStale = (status: ServiceStatus, now: number): boolean => status.checkedAt !== null && now - status.checkedAt > FRESH;

export async function fetchStatus(service: StatusService, fetcher: Http = http): Promise<ServiceStatus> {
	if (service === 'rd') {
		const stats = await dmmCall<RealDebridStats>('/api/observability/real-debrid?verbose=true', 'Reading the status', {}, fetcher);
		if (typeof stats.workingStream?.total !== 'number') throw new Error("DMM's status could not be read.");
		return readRealDebrid(stats);
	}
	const stats = await dmmCall<Parameters<typeof readTorBox>[0]>('/api/observability/torbox', 'Reading the status', {}, fetcher);
	if (typeof stats.windowHours !== 'number') throw new Error("DMM's status could not be read.");
	return readTorBox(stats);
}

export const RANGES = ['24h', '7d', '30d', '90d'] as const;
export type Range = (typeof RANGES)[number];
export interface History {
	name: string;
	/** Success rates from old to new. */
	points: { time: string; rate: number; health: Health }[];
	average: number | null;
	/** TorBox's servers: how each region did over the last hours, from every device that tried it. */
	regions?: { hours: number; list: RegionRate[] };
}
export interface RegionRate {
	name: string;
	health: Health;
	value: string;
}
const HISTORIES: Record<StatusService, [name: string, type: string, up: number, degraded: number][]> = {
	rd: [['Download servers', 'stream', 0.8, 0.5], ['API', 'rd', 0.95, 0.8], ['Torrentio', 'torrentio', 0.8, 0.4]],
	tb: [['API', 'torbox-api', 0.95, 0.5], ['Download servers', 'torbox-cdn', 0.95, 0.5]],
};
type HistoryRow = Record<string, unknown>;
/** Rows are hourly or daily, and name their rate after what they measure. */
export function readHistory(name: string, rows: readonly HistoryRow[], up: number, degraded: number): History {
	const points = rows.flatMap((row) => {
		const rate = [row.workingRate, row.avgWorkingRate, row.successRate, row.avgSuccessRate, row.rate].find((value): value is number => typeof value === 'number');
		const time = row.hour ?? row.date ?? row.time;
		return rate === undefined || typeof time !== 'string' ? [] : [{ time, rate, health: graded(rate, up, degraded) }];
	});
	return { name, points, average: points.length ? points.reduce((sum, { rate }) => sum + rate, 0) / points.length : null };
}
export async function fetchHistory(service: StatusService, range: Range, fetcher: Http = http): Promise<History[]> {
	return Promise.all(HISTORIES[service].map(async ([name, type, up, degraded]) => {
		const { data, regions, regionWindowHours } = await dmmCall<{ data?: HistoryRow[]; regions?: HistoryRow[]; regionWindowHours?: number }>(`/api/observability/history?type=${type}&range=${range}`, 'Reading the history', {}, fetcher);
		const list = readRegions(regions);
		return { ...readHistory(name, Array.isArray(data) ? data : [], up, degraded), ...(list.length ? { regions: { hours: regionWindowHours ?? 24, list } } : {}) };
	}));
}
/** A region with fewer checks than this says nothing yet (DMM web's CDN_MIN_REGION_SAMPLE). */
const MIN_REGION_CHECKS = 10;
function readRegions(rows: unknown): RegionRate[] {
	return (Array.isArray(rows) ? (rows as HistoryRow[]) : []).flatMap(({ region, okCount, failCount, rate, avgLatencyMs }) => {
		if (typeof region !== 'string' || typeof rate !== 'number') return [];
		const checks = Number(okCount) + Number(failCount);
		const enough = checks >= MIN_REGION_CHECKS;
		return [{
			name: REGIONS[region] ?? region.toUpperCase(),
			health: enough ? graded(rate, 0.9, 0.5) : 'unknown',
			value: [typeof avgLatencyMs === 'number' ? `${Math.round(avgLatencyMs)} ms` : '', enough ? `${(rate * 100).toFixed(1)}%` : `${checks} ${checks === 1 ? 'check' : 'checks'}`].filter(Boolean).join(' · '),
		}];
	});
}

const REGIONS: Record<string, string> = { ceur: 'Central Europe', weur: 'Western Europe', neur: 'Northern Europe', seur: 'Southern Europe', nord: 'Nordics', slav: 'Eastern Europe', enam: 'Eastern North America', cnam: 'Central North America', wnam: 'Western North America', snam: 'Southern North America', latm: 'Latin America', apac: 'Asia-Pacific', japn: 'Japan', indi: 'India', zafr: 'Southern Africa', hare: 'Anycast (Bunny)', erth: 'Anycast (Cloudflare)' };
export interface CdnNode {
	region: string;
	name: string;
	url: string;
	closest: boolean;
}
export interface CdnResult extends CdnNode {
	ok: boolean;
	value: string;
}
type Probe = (url: string, init: { headers?: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

async function within<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), ms);
	try {
		return await run(controller.signal);
	} finally {
		clearTimeout(timer);
	}
}
/** One node of each region TorBox lists today, its nearest first; DMM's copy of the list stands in for TorBox's. */
export async function fetchCdnNodes(fetcher: Probe = fetch as unknown as Probe): Promise<CdnNode[]> {
	for (const url of ['https://api.torbox.app/v1/api/speedtest?test_length=short', `${DMM_ORIGIN}/api/observability/torbox-cdn-nodes`]) {
		try {
			const answer = await within(10_000, async (signal) => {
				const res = await fetcher(url, { signal });
				return res.status === 200 ? ((await res.json()) as { success?: boolean; data?: { region?: string; url?: string; closest?: boolean }[] }) : null;
			});
			if (!answer || answer.success === false || !Array.isArray(answer.data)) continue;
			const regions = new Map<string, CdnNode>();
			for (const { region, url: file, closest } of answer.data) {
				if (typeof region === 'string' && typeof file === 'string' && file.startsWith('https://') && !regions.has(region)) regions.set(region, { region, name: REGIONS[region] ?? region.toUpperCase(), url: file, closest: closest === true });
			}
			if (regions.size) return [...regions.values()];
		} catch {
			// The next list.
		}
	}
	throw new Error('The list of TorBox servers could not be read.');
}
/** A request's status as soon as its headers arrive, then hung up: fetch would first read a whole 100 MB file. Null without an answer. */
export type HeadersOf = (url: string, headers: Record<string, string>, timeoutMs: number) => Promise<number | null>;
const headersOf: HeadersOf = (url, headers, timeoutMs) =>
	new Promise((resolve) => {
		const request = new XMLHttpRequest();
		const end = (status: number | null) => {
			clearTimeout(timer);
			resolve(status);
			request.onreadystatechange = null;
			request.abort();
		};
		const timer = setTimeout(() => end(null), timeoutMs);
		request.onreadystatechange = () => {
			if (request.readyState >= 2) end(request.status || null);
		};
		request.onerror = () => end(null);
		request.open('GET', url);
		for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
		request.send();
	});
/** Asks for one byte of a node's test file. A 200 ignored that, so only a 206 passes. */
export async function testCdnNode(node: CdnNode, ask: HeadersOf = headersOf, now: () => number = Date.now): Promise<CdnResult> {
	const started = now();
	const status = await ask(node.url, { Range: 'bytes=0-0' }, 8000);
	const took = now() - started;
	return status === 206 ? { ...node, ok: true, value: `${took} ms` } : { ...node, ok: false, value: status === null ? 'No answer' : `HTTP ${status}` };
}
