import { describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
import { rdPlayLinks, strmFiles } from './exports';

const D = 'https://real-debrid.com/d/ABCDEFGHIJKLMNOP';

describe('exported links', () => {
	it('registers the login, then names each file by its 13-character play id', async () => {
		const post = vi.fn(async (_url: string, _init: { body: string }) => ({ status: 200, json: async () => ({ userId: 'u/1' }) }));
		const links = await rdPlayLinks({ token: 't', clientId: 'c', clientSecret: 's', refresh: 'r' }, [{ name: 'A.mkv', url: D }], post);
		expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({ clientId: 'c', clientSecret: 's', refreshToken: 'r' });
		expect(links).toEqual([{ name: 'A.mkv', url: 'https://debridmediamanager.com/api/stremio/u%2F1/play/ABCDEFGHIJKLM' }]);
		await rdPlayLinks({ token: 't' }, [{ name: 'A.mkv', url: D }], post);
		expect(JSON.parse(post.mock.calls[1][1].body)).toEqual({ apiKey: 't' });
	});
	it('sends no login when a link cannot be exported, and shows a refusal', async () => {
		const post = vi.fn(async () => ({ status: 403, json: async () => ({}) }));
		await expect(rdPlayLinks({ token: 't' }, [{ name: 'A.mkv', url: 'https://example.com/x' }], post)).rejects.toThrow('cannot be exported');
		expect(post).not.toHaveBeenCalled();
		await expect(rdPlayLinks({ token: 't' }, [{ name: 'A.mkv', url: D }], post)).rejects.toThrow('403');
	});
	it('names .strm files after the file, never two alike', () => {
		expect(strmFiles([{ name: 'S1/Ep 1.mkv', url: 'a' }, { name: 'S2/ep 1.mp4', url: 'b' }, { name: 'Ep 1.srt', url: 'c' }])).toEqual([
			{ name: 'Ep 1.strm', text: 'a' },
			{ name: 'ep 1 (2).strm', text: 'b' },
			{ name: 'Ep 1.srt.strm', text: 'c' },
		]);
	});
});
