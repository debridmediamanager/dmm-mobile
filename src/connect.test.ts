import { describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
import { downloadEmbyPlugin, embyCommands, fetchEmbyPlugins, fetchGrabs, linkKey, maskKey, mcpCommand, NEWZNAB_LIMITS, sabForm, testSab, torznabUrl, TORZNAB_LIMITS, unlinkKey } from './connect';
import type { Http } from './dmmCall';

const KEY = 'ab'.repeat(32);
function server(...answers: [unknown, number?][]) {
	const calls: { url: string; init?: Parameters<Http>[1] }[] = [];
	const fetcher: Http = async (url, init) => {
		calls.push({ url: url.replace('https://debridmediamanager.com', ''), init });
		const [data, status = 200] = answers.shift()!;
		return { status, json: async () => data };
	};
	return { calls, fetcher };
}

describe('connecting other apps', () => {
	it('builds the Torznab address in one order whatever was tapped first', () => {
		expect(torznabUrl([], false)).toBe('https://debridmediamanager.com/api/torznab');
		expect(torznabUrl(['tb', 'rd'], true)).toBe('https://debridmediamanager.com/api/torznab/rd/tb/cached');
	});

	it('masks a key and states the limits DMM enforces', () => {
		expect(maskKey(KEY)).toBe('ababab••••••••abab');
		expect(maskKey('short')).toBe('•••••');
		expect(TORZNAB_LIMITS).toBe('20 searches a minute');
		expect(NEWZNAB_LIMITS).toBe('30 searches and 15 grabs a minute, 250 grabs a day');
	});

	it('writes the SABnzbd form, with the DMM key only when it is one', () => {
		expect(sabForm('/mnt/zurg/__all__', ' token ', KEY)).toEqual({ host: 'debridmediamanager.com', port: '443', ssl: true, urlBase: 'api/sabnzbd/mnt/zurg/__all__', apiKey: `token,${KEY}` });
		expect(sabForm('', 'token', 'nonsense')).toMatchObject({ urlBase: 'api/sabnzbd', apiKey: 'token' });
		expect(sabForm('', '', KEY).apiKey).toBe('');
	});

	it('tells a refused token from a check that could not run', async () => {
		const config = { config: { misc: { complete_dir: '/mnt/zurg/__all__', categories: ['*', 'tv'] } } };
		const good = server([{ valid: true, username: 'someone', premium: true }], [config]);
		expect(await testSab('/mnt/zurg/__all__', 'token', '', good.fetcher)).toEqual({ token: { ok: true, text: 'Real-Debrid accepted the token (someone)' }, service: { ok: true, text: 'Imports are read from /mnt/zurg/__all__' }, categories: ['*', 'tv'] });
		expect(good.calls[1].url).toBe('/api/sabnzbd/mnt/zurg/__all__/api?mode=get_config&apikey=token');
		const bad = server([{ valid: false }], [{ status: false, error: 'API Key Incorrect' }]);
		expect(await testSab('', 'x', '', bad.fetcher)).toMatchObject({ token: { ok: false }, service: { ok: false, text: 'API Key Incorrect' } });
		const unknown = server([{}, 502], [config]);
		expect((await testSab('', 'x', '', unknown.fetcher)).token.ok).toBeNull();
	});

	it('links and unlinks a provider key with the sponsor token', async () => {
		const row = { service: 'tb', hint: 'abc…xyz' };
		const { calls, fetcher } = server([{ linked: [row] }], [{ linked: [] }], [{ error: 'TorBox did not accept this key' }, 400]);
		expect(await linkKey('sponsor', 'tb', ' key ', fetcher)).toEqual([row]);
		expect(await unlinkKey('sponsor', 'tb', fetcher)).toEqual([]);
		expect(calls.map(({ init }) => [init?.method, init?.body, init?.headers?.['x-dmm-sponsor']])).toEqual([['POST', '{"service":"tb","apiKey":"key"}', 'sponsor'], ['DELETE', '{"service":"tb"}', 'sponsor']]);
		await expect(linkKey('sponsor', 'tb', 'x', fetcher)).rejects.toThrow('TorBox did not accept this key');
	});

	it('says when the next grab is free', async () => {
		const grabs = async (usage: unknown) => fetchGrabs('sponsor', 0, server([usage]).fetcher);
		expect(await grabs({ grabs: { used: 3, limit: 250, freesAt: null } })).toBe('3 of 250 grabs used in 24 hours');
		expect(await grabs({ grabs: { used: 250, limit: 250, freesAt: 90 * 60_000 } })).toBe('250 of 250 grabs used in 24 hours; next in 2 h');
		expect(await grabs({ grabs: { used: 9, limit: 250, freesAt: null }, burst: { used: 15, limit: 15, freesAt: 30_000 } })).toContain('next in 1 min');
	});

	it('keeps the key out of the Emby addresses', async () => {
		const seen: string[] = [];
		const get = (status: number, data: unknown) => async (url: string, init: { headers: Record<string, string> }) => {
			seen.push(url);
			expect(init.headers['x-api-key']).toBe(KEY);
			return { status, json: async () => data, arrayBuffer: async () => new Uint8Array([1, 2]).buffer };
		};
		expect([...(await downloadEmbyPlugin('Emby.Plugin.RdZurg.dll', KEY, get(200, null)))]).toEqual([1, 2]);
		await expect(downloadEmbyPlugin('Emby.Plugin.DlZurg.dll', KEY, get(404, null))).rejects.toThrow('not been published');
		await expect(downloadEmbyPlugin('Emby.Plugin.RdZurg.dll', KEY, get(401, { error: 'Sponsorship is no longer active' }))).rejects.toThrow('no longer active');
		expect(await fetchEmbyPlugins(KEY, get(200, [{ assembly: 'a.dll', version: '1.2', sha256: 'f0', size: 9 }, {}]) as never)).toEqual({ 'a.dll': { version: '1.2', sha256: 'f0' } });
		expect(seen.join()).not.toContain(KEY);
	});

	it('writes DMM web’s Emby commands for the chosen plugin, with no key in them', () => {
		const url = 'https://debridmediamanager.com/api/emby-plugins/Emby.Plugin.TbZurg.dll';
		expect(embyCommands('Emby.Plugin.TbZurg.dll')).toEqual({
			download: `read -rs DMM_API_KEY && export DMM_API_KEY\ncurl -fLOJ -H "X-Api-Key: $DMM_API_KEY" ${url}`,
			checksum: `curl -fsS -H "X-Api-Key: $DMM_API_KEY" ${url}.sha256 | shasum -a 256 -c`,
			docker: 'docker cp Emby.Plugin.TbZurg.dll emby:/config/plugins/\ndocker restart emby',
			linux: 'sudo install -m 644 Emby.Plugin.TbZurg.dll /var/lib/emby/plugins/\nsudo systemctl restart emby-server',
		});
	});

	it('writes the MCP command with placeholders for provider keys', () => {
		expect(mcpCommand('KEY', ['x-tb-key'])).toBe('claude mcp add --transport http dmm https://debridmediamanager.com/mcp \\\n  --header "x-api-key: KEY" \\\n  --header "x-tb-key: YOUR_TORBOX_KEY"');
	});
});
