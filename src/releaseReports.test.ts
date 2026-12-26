import { describe, expect, it, vi } from 'vitest';
vi.mock('./searchToken', () => ({ searchToken: { get: async () => ['token', 'hash'] } }));
import { reportMany, reportRelease, seeders, withLogin } from './releaseReports';

const answer = (status: number) => vi.fn(async (_path: string, _init?: RequestInit) => new Response('{}', { status }));
const bodyOf = (post: ReturnType<typeof answer>) => JSON.parse(String(post.mock.calls[0][1]?.body));

describe('reporting a release', () => {
	it('sends the reason with the token and one reporter per account', async () => {
		const post = answer(200);
		await reportRelease('a'.repeat(40), 'anime:anidb-1', 'wrong_imdb', { rd: 'rd-key', tb: 'tb-key' }, post);
		expect(post.mock.calls[0][0]).toBe('/api/report');
		expect(bodyOf(post)).toMatchObject({ hash: 'a'.repeat(40), imdbId: 'anime:anidb-1', type: 'wrong_imdb', dmmProblemKey: 'token', solution: 'hash' });
		expect(bodyOf(post).userId).toBeTruthy();
	});
	it('needs a provider, and says when DMM refuses', async () => {
		await expect(reportRelease('a', 'tt1', 'porn', {}, answer(200))).rejects.toThrow('Sign in');
		await expect(reportRelease('a', 'tt1', 'porn', { rd: 'k' }, answer(500))).rejects.toThrow('500');
	});
});

it('asks for track languages with a login, which DMM refuses an app without', async () => {
	const post = answer(200);
	await withLogin(() => [{ service: 'pm', apiKey: 'key' }], post)('/api/library/mediainfo', { method: 'POST', body: JSON.stringify({ hashes: ['a'], view: 'subtitles' }) });
	expect(bodyOf(post)).toEqual({ hashes: ['a'], view: 'subtitles', identity: { service: 'pm', apiKey: 'key' } });
});

describe('reporting a whole list', () => {
	const hashes = Array.from({ length: 250 }, (_, n) => String(n).padStart(40, '0'));
	const server = (...statuses: number[]) => vi.fn(async (_path: string, init?: RequestInit) => {
		const status = statuses.shift() ?? 200;
		return new Response(JSON.stringify({ success: status === 200, reported: JSON.parse(String(init?.body)).reports.length }), { status });
	});
	it('goes in hundreds, spaced for DMM\'s limit', async () => {
		const post = server();
		const waits: number[] = [];
		expect(await reportMany(hashes, 'tt1', 'porn', { rd: 'k' }, post, async (ms) => void waits.push(ms))).toBe(250);
		expect(post.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).reports.length)).toEqual([100, 100, 50]);
		expect(waits).toEqual([2500, 2500]);
	});
	it('counts what landed when a later batch fails, and fails when none did', async () => {
		expect(await reportMany(hashes, 'tt1', 'porn', { rd: 'k' }, server(200, 429), async () => undefined)).toBe(100);
		await expect(reportMany(hashes, 'tt1', 'porn', { rd: 'k' }, server(500), async () => undefined)).rejects.toThrow('500');
	});
});

it('asks for seeders with the search token', async () => {
	const get = vi.fn(async (_path: string) => new Response('{"seeders":3,"leechers":1}'));
	expect(await seeders('abc', get)).toEqual({ seeders: 3, leechers: 1 });
	expect(get.mock.calls[0][0]).toBe('/api/torrents/stats?hash=abc&dmmProblemKey=token&solution=hash');
});
