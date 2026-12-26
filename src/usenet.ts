import { callDmm, DmmError, type DmmFetch } from './dmmCall';
import { DMM_ORIGIN } from './tvLink';
import { safeNzbName } from './web/utils/nzbName';
import { fetchTorBoxPlan, PRO_PLAN } from './web/utils/torboxPlan';
import type { UsenetResult } from './webStubs/services/nzb2rd';

/** DMM web's Usenet tab: a title's postings on DMM's indexers, sent to Real-Debrid or TorBox, or saved as a cleaned NZB. */
export type Proof = () => Promise<Record<string, string>>;
export type { UsenetResult };

export async function searchUsenet(target: { imdbId: string; season?: number; title: string }, proof: Proof, fetcher?: DmmFetch): Promise<UsenetResult[]> {
	const query = `imdbId=${target.imdbId}&title=${encodeURIComponent(target.title)}${target.season === undefined ? '' : `&seasonNum=${target.season}`}`;
	const body = await callDmm(`/api/nzb2rd/search?${query}`, { headers: await proof() }, fetcher);
	return Array.isArray(body.results) ? body.results : [];
}

export interface UsenetTransfer {
	releaseId: string;
	status: 'pending' | 'completed' | 'failed';
	jobId: string;
	error?: string | null;
	/** True when this account gets it anyway, false when sending it joins the transfer. */
	yours?: boolean;
}

/** Which postings somebody already sent. Only a label: without it, sending one again joins the transfer on DMM's side. */
export async function usenetTransfers(ids: string[], rdKey: string | null, fetcher?: DmmFetch): Promise<Map<string, UsenetTransfer>> {
	if (!ids.length) return new Map();
	const body = await callDmm('/api/nzb2rd/registered', { method: 'POST', headers: rdKey ? { 'x-rd-api-key': rdKey } : {}, json: { ids: ids.slice(0, 200) } }, fetcher).catch(() => null);
	const rows: UsenetTransfer[] = Array.isArray(body?.transfers) ? body.transfers : [];
	return new Map(rows.map((row) => [row.releaseId, row]));
}

export interface RdOauth {
	clientId: string;
	clientSecret: string;
	refreshToken: string;
}

/** 'held': it was already fetched and is now in the library. 'joined': somebody's transfer delivers it here too. 'started': a new one. */
export async function sendUsenetToRd(input: { id: string; title: string; imdbId: string; rdKey: string; oauth: RdOauth | null; returnPath?: string }, sponsorToken: string | null, fetcher?: DmmFetch): Promise<'held' | 'joined' | 'started'> {
	const answer = await callDmm('/api/nzb2rd/jobs', { method: 'POST', headers: sponsorToken ? { 'x-dmm-sponsor': sponsorToken } : {}, json: input }, fetcher);
	if (answer.duplicate === 'completed') {
		if (answer.added === false) throw new Error('DMM has this release, but Real-Debrid did not take it. Try again in a few minutes.');
		return 'held';
	}
	return answer.duplicate ? 'joined' : 'started';
}

/** The posting's NZB with the indexer's fingerprints taken off by DMM. */
export async function cleanNzb(release: Pick<UsenetResult, 'id' | 'title'>, proof: Proof, get: (url: string, init: { headers: Record<string, string> }) => Promise<Response> = (url, init) => fetch(url, init)): Promise<{ name: string; text: string }> {
	const response = await get(`${DMM_ORIGIN}/api/nzb2rd/download?id=${encodeURIComponent(release.id)}&title=${encodeURIComponent(release.title)}`, { headers: await proof() });
	if (!response.ok) {
		const body = (await response.json().catch(() => null)) as { error?: string } | null;
		throw new DmmError(body?.error || `DMM answered ${response.status}.`, response.status);
	}
	return { name: safeNzbName(release.title || release.id), text: await response.text() };
}

const PLAN_MS = 5 * 60_000;
const plans = new Map<string, { at: number; plan: Promise<number | null> }>();
/** TorBox's `plan` number for a key, kept a few minutes unless `fresh`; null when TorBox gave no answer, which is asked again next time. Without a key (none, or the demo's) nothing is asked. */
export async function torBoxPlan(key: string | null, ask: (key: string) => Promise<number | null> = fetchTorBoxPlan, fresh = false): Promise<number | null> {
	if (!key) return null;
	const held = plans.get(key);
	if (held && !fresh && Date.now() - held.at < PLAN_MS) return held.plan;
	const plan = ask(key).then((answer) => {
		if (answer === null && plans.get(key)?.plan === plan) plans.delete(key);
		return answer;
	});
	plans.set(key, { at: Date.now(), plan });
	return plan;
}
/** TorBox takes Usenet releases on Pro alone. A plan it did not tell is no reason to hold a paid account back. */
export const takesUsenet = (plan: number | null): boolean => plan === null || plan === PRO_PLAN;

/** The last check before a release goes to TorBox: the sheet may have opened before the plan was known, and the plan may have changed since. No key: none connected, or the demo's. */
export async function checkTorBox(key: string | null, ask?: (key: string) => Promise<number | null>): Promise<void> {
	if (!key) throw new Error('Connect TorBox in Accounts first.');
	if (!takesUsenet(await torBoxPlan(key, ask, true))) throw new Error('TorBox takes Usenet releases on its Pro plan only.');
}
