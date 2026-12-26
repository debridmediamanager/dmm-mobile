import { describe, expect, it, vi } from 'vitest';
vi.mock('./searchToken', () => ({ searchToken: { get: async () => ['token', 'hash'] } }));
import { reportRelease, withLogin } from './releaseReports';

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
