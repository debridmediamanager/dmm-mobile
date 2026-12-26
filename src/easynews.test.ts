import { expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));
import { EasynewsAccount, type EasynewsSend } from './easynews';

// Shapes from DMM's routes (dmm src/pages/api/easynews/*): Easynews itself is never asked in a test.
const file = { path: 'abc.mkv/Show.S01E02.1080p.mkv', title: 'Show.S01E02.1080p.mkv', size: 900, sig: 's' };
const account = (send: EasynewsSend) => new EasynewsAccount(() => undefined, send, { read: async () => JSON.stringify({ login: { username: 'u', password: 'p' } }), write: async () => undefined });

it('pins a file for zurg with the login and the sponsor proof', async () => {
	const item = { imdbId: 'tt1', pins: [{ id: 'abc', release: 'Show.S01E01.mkv' }] };
	const send = vi.fn<EasynewsSend>(async () => ({ status: 200, data: { item } }));
	const now = await account(send).sendToZurg(file, { imdbId: 'tt1', kind: 'show', title: 'Show' }, 'proof');
	expect(send).toHaveBeenCalledWith('/api/easynews/send', { path: file.path, sig: 's', size: 900, imdbId: 'tt1', kind: 'show', title: 'Show', username: 'u', password: 'p' }, { 'x-dmm-sponsor': 'proof' });
	expect(now).toEqual(item);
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

// DMM web keeps this one in the browser (`en:sendToZurg`, not among its SYNCED_KEYS): DMM's server would drop it.
it('shows Send to zurg until it is switched off here, over a restart and a sign-out, and syncs nothing', async () => {
	let text: string | null = JSON.stringify({ login: { username: 'u', password: 'p' } });
	const open = () => new EasynewsAccount(() => undefined, async () => ({ status: 200, data: {} }), { read: async () => text, write: async (next) => void (text = next) });
	const first = open();
	await first.load();
	expect(first.sendsToZurg).toBe(true);
	await first.setSendsToZurg(false);
	expect(JSON.parse(text!)).toEqual({ login: { username: 'u', password: 'p' }, sendToZurg: false });
	const second = open();
	await second.signOut();
	await second.signIn('u', 'p');
	expect([second.sendsToZurg, Object.keys(second.state())]).toEqual([false, ['en:account']]);
	await second.setSendsToZurg(true);
	expect(open().sendsToZurg).toBe(true);
	await second.forget();
	expect(JSON.parse(text!)).toEqual({});
});
