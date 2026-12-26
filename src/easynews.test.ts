import { expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));
import { EasynewsAccount, type EasynewsSend } from './easynews';

// Shapes from DMM's routes (dmm src/pages/api/easynews/*): Easynews itself is never asked in a test.
const file = { path: 'abc.mkv/Show.S01E02.1080p.mkv', title: 'Show.S01E02.1080p.mkv', size: 900, sig: 's' };
const account = (send: EasynewsSend) => new EasynewsAccount(() => undefined, send, { read: async () => JSON.stringify({ login: { username: 'u', password: 'p' } }), write: async () => undefined });

it('pins a file for zurg with the login and the sponsor proof', async () => {
	const send = vi.fn<EasynewsSend>(async () => ({ status: 200, data: { item: {} } }));
	await account(send).sendToZurg(file, { imdbId: 'tt1', kind: 'show', title: 'Show' }, 'proof');
	expect(send).toHaveBeenCalledWith('/api/easynews/send', { path: file.path, sig: 's', size: 900, imdbId: 'tt1', kind: 'show', title: 'Show', username: 'u', password: 'p' }, { 'x-dmm-sponsor': 'proof' });
});

it('says why DMM refused', async () => {
	await expect(account(async () => ({ status: 409, data: { error: 'Your wanted list is full (100 titles)' } })).sendToZurg(file, { imdbId: 'tt1', kind: 'show', title: 'Show' }, 'proof')).rejects.toThrow('wanted list is full');
	await expect(account(async () => ({ status: 200, data: {} })).nzb(file, { imdbId: 'tt1', kind: 'show' }, async () => new Response('{"error":"No such item"}', { status: 404 }))).rejects.toThrow('No such item');
});

it('fetches a cleaned NZB under a safe name', async () => {
	const get = vi.fn(async (_url: string, _init: RequestInit) => new Response('<nzb/>'));
	const nzb = await account(async () => ({ status: 200, data: {} })).nzb(file, { imdbId: 'tt1', kind: 'show' }, get);
	expect(nzb.text).toBe('<nzb/>');
	expect(nzb.name).toMatch(/\.nzb$/);
	expect(JSON.parse(String(get.mock.calls[0][1].body))).toMatchObject({ path: file.path, sig: 's', username: 'u' });
});
