import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));

import type { DmmFetch } from './dmmCall';
import { boardFacts, boardLabel, canFulfil, canWithdraw, failureOf, fetchBoard, fetchLeaders, fetchMine, fileRequest, fulfil, linkSends, mineLabel, thank, towardReward, withdraw, type FulfillerStats, type PublicRequest } from './requests';

// The board and the leaderboard as DMM answered an anonymous read, titles, hashes and names replaced. The rest comes from
// dmm 04ee3a5d's src/pages/api/requests and its tests; it was never seen signed in.
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./test/fixtures/${name}-2026-12-26.json`, import.meta.url), 'utf8'));
const row = (over: Partial<PublicRequest> = {}): PublicRequest => ({ ...fixture('dmm-requests-board').requests[0], ...over });

function server(...answers: [status: number, body: unknown][]) {
	const calls: { url: string; method: string; headers: Record<string, string>; body: any }[] = [];
	const fetcher: DmmFetch = async (url, init) => {
		calls.push({ url: url.replace(/^https?:\/\/[^/]+/, ''), method: init?.method ?? 'GET', headers: init?.headers ?? {}, body: init?.body ? JSON.parse(init.body) : undefined });
		const [status, body] = answers[Math.min(calls.length, answers.length) - 1];
		return { status, json: async () => body };
	};
	return { calls, fetcher };
}

describe('the board', () => {
	it('reads signed out, and asks for what TorBox has only with a TorBox key', async () => {
		const open = server([200, fixture('dmm-requests-board')]);
		expect(await fetchBoard({ rd: null, tb: null }, 0, true, open.fetcher)).toMatchObject({ hasMore: true, requests: [{ wantedBy: 2 }, {}, {}] });
		expect(open.calls[0]).toMatchObject({ url: '/api/requests?limit=25', headers: {} });
		const signedIn = server([200, {}]);
		await fetchBoard({ rd: 'rd', tb: 'tb' }, 25, true, signedIn.fetcher);
		expect(signedIn.calls[0]).toMatchObject({ url: '/api/requests?offset=25&limit=25&servable=1', headers: { 'x-rd-access-token': 'rd', 'x-tb-api-key': 'tb' } });
	});

	it('offers a send only for a request TorBox can serve that is not your own', () => {
		expect(canFulfil(row({ tbCached: true }), true)).toBe(true);
		expect(canFulfil(row({ status: 'failed' }), true)).toBe(true);
		expect(canFulfil(row(), false)).toBe(false);
		for (const over of [{ mine: true }, { tbUnservable: true }, { tbCached: false }, { status: 'claimed' }, { status: 'fulfilled' }]) expect(canFulfil(row(over), true)).toBe(false);
	});

	it('withdraws only your own, while nobody is sending it', () => {
		expect(canWithdraw(row())).toBe(false);
		expect(canWithdraw(row({ mine: true }))).toBe(true);
		expect(canWithdraw(row({ mine: true, status: 'claimed' }))).toBe(false);
		expect(canWithdraw(row({ status: 'stalled' }), true)).toBe(true);
		expect(canWithdraw(row({ status: 'fulfilled' }), true)).toBe(false);
	});

	it('says where a request stands to its asker and to a sender', () => {
		expect(mineLabel(row({ status: 'claimed' }))).toBe('On its way to your library');
		expect(mineLabel(row({ status: 'failed', error: 'uncached' }))).toBe('Waiting. Last try: not cached');
		expect(boardLabel(row({ status: 'claimed', sendingByMe: true }))).toBe('You are sending it');
		expect(boardFacts(row({ tbCached: true, tries: 2 }), false)).toEqual(['TorBox has it', 'Wanted by 2', 'tried 2×']);
		expect(boardFacts(row({ tbCached: true, wantedBy: 1 }), true)).toEqual([]);
		expect(failureOf(row({ status: 'failed', error: 'uncached' }))).toBeNull();
		expect(failureOf(row({ status: 'failed', error: 'All torrent sources failed: x' }))).toBe('Could not fetch the .torrent file');
		expect(failureOf(row({ status: 'open', error: 'old' }))).toBeNull();
	});
});

describe('asking', () => {
	const ask = { hash: 'a'.repeat(40), imdbId: 'tt0133093', title: 'The Matrix', mediaType: 'movie' as const, returnPath: '/movie/tt0133093' };

	it('saves the login with a filed request, as DMM web does, and nothing of the cast settings', async () => {
		const login = { clientId: 'i', clientSecret: 's', refreshToken: 'r' };
		const { calls, fetcher } = server([200, { request: row({ mine: true }) }], [200, {}]);
		expect(await fileRequest(ask, 'rd', login, null, fetcher)).toMatchObject({ delivered: false, request: { mine: true } });
		expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/requests', headers: { 'x-rd-access-token': 'rd' }, body: ask });
		expect(calls[1]).toMatchObject({ method: 'POST', url: '/api/stremio/cast/saveProfile' });
		expect(calls[1].body).toEqual(login);
	});

	it('saves no login when Real-Debrid had the release already', async () => {
		const { calls, fetcher } = server([200, { delivered: true }]);
		expect(await fileRequest(ask, 'rd', { apiKey: 'rd' }, null, fetcher)).toEqual({ delivered: true });
		expect(calls).toHaveLength(1);
	});

	it('lists, withdraws and thanks with the asker\'s login', async () => {
		const { calls, fetcher } = server([200, {}]);
		expect(await fetchMine('rd', fetcher)).toEqual([]);
		await withdraw('a/b', 'rd', fetcher);
		await thank('a', 'rd', fetcher);
		expect(calls.map(({ method, url, headers }) => [method, url, headers['x-rd-access-token']])).toEqual([['GET', '/api/requests?mine=1', 'rd'], ['DELETE', '/api/requests/a%2Fb', 'rd'], ['POST', '/api/requests/a/thanks', 'rd']]);
	});
});

describe('sending', () => {
	it("spends the sender's TorBox and says when it was not needed", async () => {
		const { calls, fetcher } = server([200, { jobId: 'j1' }], [200, { delivered: true }], [409, { error: 'TorBox does not have it', uncached: true }]);
		expect(await fulfil('a', { rd: null, tb: 'tb' }, fetcher)).toEqual({ jobId: 'j1', delivered: false });
		expect(calls[0]).toMatchObject({ url: '/api/requests/a/fulfill', body: { tbKey: 'tb' } });
		expect(await fulfil('a', { rd: null, tb: 'tb' }, fetcher)).toEqual({ jobId: null, delivered: true });
		await expect(fulfil('a', { rd: null, tb: 'tb' }, fetcher)).rejects.toMatchObject({ message: 'TorBox does not have it', data: { uncached: true } });
	});

	it('links the sends and counts toward the next reward', async () => {
		const { calls, fetcher } = server([200, { credited: 23, sendsPerBlock: 10 }]);
		const stats = await linkSends({ rd: null, tb: 'tb' }, 'dmm-key', true, fetcher);
		expect(calls[0]).toMatchObject({ method: 'POST', headers: { 'x-tb-api-key': 'tb' }, body: { apiKey: 'dmm-key', showName: true } });
		expect(towardReward(stats)).toBe(3);
		expect(towardReward({ credited: 3 } as FulfillerStats)).toBe(0);
	});

	it('reads the leaderboard, most of it nameless', async () => {
		const { week } = await fetchLeaders(server([200, fixture('dmm-requests-leaderboard')]).fetcher);
		expect(week.slice(0, 2)).toEqual([{ name: 'fulfiller-1', sends: 32 }, { name: null, sends: 4 }]);
	});
});
