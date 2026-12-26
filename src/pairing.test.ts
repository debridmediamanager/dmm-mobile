import { describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));
import type { Http } from './dmmCall';
import { approveKodi, approveTv, formatCode, isWholeCode, sharedNames } from './pairing';
import { stateFromApp } from './sync';

function server(status: number, data: unknown) {
	const sent: { url: string; body: Record<string, unknown> }[] = [];
	const fetcher: Http = async (url, init) => {
		sent.push({ url, body: JSON.parse(init!.body!) });
		return { status, json: async () => data };
	};
	return { sent, fetcher };
}
const state = { ...stateFromApp({ rd: { token: 'rd-token' }, tb: { token: 'tb-token' } }, {} as never), 'trakt:accessToken': '"t"', 'en:account': '{"username":"u","password":"p"}', 'dmm:apiKey': '"k"' };

describe('linking a TV or Kodi', () => {
	it('reads a code however it arrives', () => {
		expect(['abcd efgh', 'ABCD-EFGH', 'https://debridmediamanager.com/tv?code=abcd-efgh', 'abcdefghij'].map(formatCode)).toEqual(Array(4).fill('ABCD-EFGH'));
		expect(formatCode('abc')).toBe('ABC');
		expect([isWholeCode('ABCD-EFGH'), isWholeCode('ABCD-EFG')]).toEqual([true, false]);
	});

	it('names everything a TV will get, before it is sent', () => {
		expect(sharedNames(state)).toEqual(['Real-Debrid', 'TorBox', 'Trakt', 'Easynews', 'DMM API key']);
		expect(sharedNames({})).toEqual([]);
	});

	it("sends the logins without put.io's and names what was linked", async () => {
		const { sent, fetcher } = server(200, { services: ['rd', 'tb'] });
		expect(await approveTv('ABCD-EFGH', { ...state, 'pt:token': 'x', 'dmm:accounts:pt': 'x' }, false, fetcher)).toEqual({ linked: ['Real-Debrid', 'TorBox'] });
		expect(sent[0]).toEqual({ url: 'https://debridmediamanager.com/api/tv/approve', body: { userCode: 'ABCD-EFGH', state, confirmOtherNetwork: false } });
	});

	it('leaves another network for the person to confirm, and throws every other refusal', async () => {
		expect(await approveTv('ABCD-EFGH', state, false, server(428, { otherNetwork: true, error: 'The TV is on another connection.' }).fetcher)).toEqual({ otherNetwork: 'The TV is on another connection.' });
		await expect(approveTv('ABCD-EFGH', state, false, server(404, { error: 'That code has expired.' }).fetcher)).rejects.toThrow('expired');
	});

	it('gives Kodi cast tokens, never a login', async () => {
		const { sent, fetcher } = server(200, { accounts: [{ name: 'Real-Debrid' }], sponsor: true });
		expect(await approveKodi('ABCD-EFGH', { rd: 'CASTTOKEN' }, 'KEY', true, fetcher)).toEqual({ linked: ['Real-Debrid', 'your sponsorship'] });
		expect(sent[0].body).toEqual({ userCode: 'ABCD-EFGH', casts: { rd: 'CASTTOKEN' }, apiKey: 'KEY', confirmOtherNetwork: true });
	});
});
