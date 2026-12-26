import { callDmm, type DmmFetch } from './dmmCall';
import { failureNote, isClaimable, type PublicRequest } from './web/utils/contentRequest';

/** DMM web's request board (dmm src/pages/requests.tsx, src/utils/contentRequestsApi.ts): Real-Debrid users ask for a release, TorBox users send it. */
export type { PublicRequest };
export { failureNote };
export const PAGE_SIZE = 25;

/** Keys go in headers: DMM's proxy logs request lines. */
export interface RequestKeys {
	rd: string | null;
	tb: string | null;
}
const headers = ({ rd, tb }: Partial<RequestKeys>): Record<string, string> => ({ ...(rd ? { 'x-rd-access-token': rd } : {}), ...(tb ? { 'x-tb-api-key': tb } : {}) });
const one = (id: string, action = '') => `/api/requests/${encodeURIComponent(id)}${action}`;

/** A page of the board, oldest first; `servable` keeps only what TorBox has cached, which needs a TorBox key. */
export async function fetchBoard(keys: RequestKeys, offset: number, servable: boolean, fetcher?: DmmFetch): Promise<{ requests: PublicRequest[]; hasMore: boolean }> {
	const data = await callDmm(`/api/requests?${offset ? `offset=${offset}&` : ''}limit=${PAGE_SIZE}${servable && keys.tb ? '&servable=1' : ''}`, { headers: headers(keys) }, fetcher);
	return { requests: Array.isArray(data.requests) ? data.requests : [], hasMore: data.hasMore === true };
}

export async function fetchMine(rd: string, fetcher?: DmmFetch): Promise<PublicRequest[]> {
	const data = await callDmm('/api/requests?mine=1', { headers: headers({ rd }) }, fetcher);
	return Array.isArray(data.requests) ? data.requests : [];
}

export interface NewRequest {
	hash: string;
	imdbId: string;
	title?: string | null;
	mediaType: 'movie' | 'show';
	/** The whole release in bytes. */
	sizeBytes?: number;
	returnPath?: string;
}
export type RdLogin = { clientId: string; clientSecret: string; refreshToken: string } | { apiKey: string };

/**
 * Asks for a release; asking twice returns the row already there. `delivered`: Real-Debrid had it and it is in the
 * asker's library now. A filed request also saves the Real-Debrid login as DMM web does: it may be sent days later,
 * after today's token has died, and DMM mints the asker's token from that login.
 */
export async function fileRequest(input: NewRequest, rd: string, login: RdLogin, sponsorToken: string | null, fetcher?: DmmFetch): Promise<{ delivered: true } | { delivered: false; request: PublicRequest }> {
	const data = await callDmm('/api/requests', { method: 'POST', headers: headers({ rd }), json: input }, fetcher);
	if (data.delivered === true) return { delivered: true };
	void callDmm('/api/stremio/cast/saveProfile', { method: 'POST', headers: sponsorToken ? { 'x-dmm-sponsor': sponsorToken } : {}, json: login }, fetcher).catch(() => undefined);
	return { delivered: false, request: data.request };
}

/** Sends somebody else's request with the caller's TorBox. `delivered`: Real-Debrid had it, so TorBox was not used. */
export async function fulfil(id: string, keys: { rd: string | null; tb: string }, fetcher?: DmmFetch): Promise<{ jobId: string | null; delivered: boolean }> {
	const data = await callDmm(one(id, '/fulfill'), { method: 'POST', headers: headers({ rd: keys.rd }), json: { tbKey: keys.tb } }, fetcher);
	return data.delivered === true ? { jobId: null, delivered: true } : { jobId: String(data.jobId ?? ''), delivered: false };
}
export const withdraw = async (id: string, rd: string, fetcher?: DmmFetch): Promise<void> => void (await callDmm(one(id), { method: 'DELETE', headers: headers({ rd }) }, fetcher));
export const thank = async (id: string, rd: string, fetcher?: DmmFetch): Promise<void> => void (await callDmm(one(id, '/thanks'), { method: 'POST', headers: headers({ rd }) }, fetcher));

export interface SendAttempt {
	title: string | null;
	hash: string;
	status: 'sending' | 'delivered' | 'failed';
	reason: string | null;
	startedAt: string;
	endedAt: string | null;
}
export interface FulfillerStats {
	sends: number;
	thanked: number;
	credited: number;
	sendsPerBlock: number;
	daysPerBlock: number;
	linked: boolean;
	showName: boolean;
	earnedUntil: string | null;
	sending: number;
	recent: SendAttempt[];
}
export const fetchSends = (keys: RequestKeys, fetcher?: DmmFetch): Promise<FulfillerStats> => callDmm('/api/requests/fulfiller', { headers: headers(keys) }, fetcher);
/** Ties the caller's sends to the account whose DMM API key this is. */
export const linkSends = (keys: RequestKeys, apiKey: string, showName: boolean, fetcher?: DmmFetch): Promise<FulfillerStats> => callDmm('/api/requests/fulfiller', { method: 'POST', headers: headers(keys), json: { apiKey, showName } }, fetcher);
export const towardReward = (stats: FulfillerStats): number => (stats.sendsPerBlock > 0 ? stats.credited % stats.sendsPerBlock : 0);

export interface Leader {
	/** Only for those who chose to show it. */
	name: string | null;
	sends: number;
}
export async function fetchLeaders(fetcher?: DmmFetch): Promise<{ week: Leader[]; allTime: Leader[] }> {
	const data = await callDmm('/api/requests/leaderboard', {}, fetcher);
	return { week: Array.isArray(data.week) ? data.week : [], allTime: Array.isArray(data.allTime) ? data.allTime : [] };
}

/** Who may send a row: a TorBox user, for a request still open that is not their own and that TorBox can serve. */
export const canFulfil = (row: PublicRequest, hasTorBox: boolean): boolean => hasTorBox && isClaimable(row.status) && !row.mine && !row.tbUnservable && row.tbCached !== false;
/** On the board only the asker's own open rows; among their own requests a paused one too. */
export const canWithdraw = (row: PublicRequest, own = false): boolean => (own || row.mine) && (isClaimable(row.status) || (own && row.status === 'stalled'));

const lastTryUncached = (row: PublicRequest): boolean => row.status === 'failed' && row.error === 'uncached';
const BOARD: Record<string, string> = { open: 'Open', failed: 'Open, last try failed', claimed: 'Being sent', fulfilled: 'Sent', cancelled: 'Withdrawn', stalled: 'Paused', expired: 'Expired' };
const MINE: Record<string, string> = {
	open: 'Waiting for someone to send it',
	failed: 'Waiting. The last try failed',
	claimed: 'On its way to your library',
	fulfilled: 'Sent to your library',
	cancelled: 'Withdrawn',
	stalled: 'Paused. Connect Real-Debrid again, then request it again',
	expired: 'Expired. Nobody sent it in 60 days',
};
export const mineLabel = (row: PublicRequest): string => (lastTryUncached(row) ? 'Waiting. Last try: not cached' : (MINE[row.status] ?? row.status));
export const boardLabel = (row: PublicRequest): string => (row.sendingByMe ? 'You are sending it' : lastTryUncached(row) ? 'Open, last try: not cached' : (BOARD[row.status] ?? row.status));

/** What else a board row says, after its status. `onlyServable`: every row shown is on TorBox, so none says so. */
export const boardFacts = (row: PublicRequest, onlyServable: boolean): string[] => [
	...(row.tbUnservable ? ["TorBox can't serve it yet"] : []),
	...(row.tbCached === true && !row.tbUnservable && !onlyServable ? ['TorBox has it'] : []),
	...(row.tbCached === false ? ['Not on TorBox yet'] : []),
	...(row.wantedBy > 1 ? [`Wanted by ${row.wantedBy}`] : []),
	...(row.mine ? ['Yours'] : []),
	...(row.tries > 0 ? [`tried ${row.tries}×`] : []),
];
export const failureOf = (row: PublicRequest, own = false): string | null => (row.status === 'failed' || (own && row.status === 'stalled') ? failureNote(row.error) : null);
