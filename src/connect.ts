import { dmmCall, http, type Http } from './dmmCall';
import { DMM_ORIGIN } from './tvLink';
import { RATE_LIMIT_CONFIGS } from './web/services/rateLimit/configs';
import { SAB_KEY_SEPARATOR, sabUrlBase } from './web/services/sabnzbdProxy';
import type { TorznabLiveService } from './web/utils/sponsorProviders';

/** What other apps are given to use DMM: DMM web's /torznab, /newznab, /sabnzbd, /jellyfin, /emby and /mcp pages. */

/** Enough of a key to recognise it, never enough to use it (DMM web's maskApiKey). */
export const maskKey = (key: string): string => (key.length <= 12 ? '•'.repeat(key.length) : `${key.slice(0, 6)}${'•'.repeat(8)}${key.slice(-4)}`);

/** Whose cache decides a torrent's seeder count; the last three need that provider's key linked at DMM first. */
export const FEEDS = [
	{ id: 'rd', name: 'Real-Debrid' },
	{ id: 'ad', name: 'AllDebrid' },
	{ id: 'dl', name: 'Debrid-Link' },
	{ id: 'tb', name: 'TorBox' },
	{ id: 'pm', name: 'Premiumize' },
	{ id: 'oc', name: 'Offcloud' },
] as const;
export type Feed = (typeof FEEDS)[number]['id'];

/** The indexer address: no service means a copy on Real-Debrid or AllDebrid counts. The app adds `/api` itself. */
export const torznabUrl = (services: readonly Feed[], cachedOnly: boolean): string =>
	`${DMM_ORIGIN}/api/torznab${FEEDS.filter(({ id }) => services.includes(id)).map(({ id }) => `/${id}`).join('')}${cachedOnly ? '/cached' : ''}`;
export const newznabUrl = (): string => `${DMM_ORIGIN}/api/newznab`;
export const jellyfinUrl = (key: string): string => `${DMM_ORIGIN}/api/plugins/manifest.json?apikey=${key}`;
export const mcpUrl = (): string => `${DMM_ORIGIN}/mcp`;

const perMinute = ({ rateLimit }: { rateLimit: number }) => rateLimit;
export const TORZNAB_LIMITS = `${perMinute(RATE_LIMIT_CONFIGS.torznabSearch)} searches a minute`;
export const NEWZNAB_LIMITS = `${perMinute(RATE_LIMIT_CONFIGS.newznabSearch)} searches and ${perMinute(RATE_LIMIT_CONFIGS.newznabGrab)} grabs a minute, ${RATE_LIMIT_CONFIGS.newznabGrabDay.rateLimit} grabs a day`;
export const TORZNAB_CATEGORIES = '2000–2045 films, 5000–5045 shows, 3030 audiobooks';
export const NEWZNAB_CATEGORIES = '2000–2045 films, 5000–5045 shows, 5070 anime';

export const MCP_KEYS = [
	{ header: 'x-rd-key', name: 'Real-Debrid', value: 'YOUR_REAL_DEBRID_TOKEN' },
	{ header: 'x-tb-key', name: 'TorBox', value: 'YOUR_TORBOX_KEY' },
	{ header: 'x-ad-key', name: 'AllDebrid', value: 'YOUR_ALLDEBRID_KEY' },
] as const;
export type McpHeader = (typeof MCP_KEYS)[number]['header'];

/** Claude Code's one line; the provider keys stay placeholders, as on DMM web. */
export const mcpCommand = (key: string, headers: readonly McpHeader[]): string =>
	[`claude mcp add --transport http dmm ${mcpUrl()}`, `  --header "x-api-key: ${key}"`, ...MCP_KEYS.filter(({ header }) => headers.includes(header)).map(({ header, value }) => `  --header "${header}: ${value}"`)].join(' \\\n');

export interface LinkedKey {
	service: TorznabLiveService;
	hint: string;
}
const linkedOf = (answer: { linked?: LinkedKey[] }): LinkedKey[] => (Array.isArray(answer.linked) ? answer.linked : []);

/** The provider keys DMM asks TorBox, Premiumize and Offcloud with for the Torznab feeds. */
export const fetchLinkedKeys = async (sponsor: string, fetcher: Http = http): Promise<LinkedKey[]> => linkedOf(await dmmCall('/api/sponsor/provider-key', 'Reading the linked keys', { sponsor }, fetcher));
export const linkKey = async (sponsor: string, service: TorznabLiveService, apiKey: string, fetcher: Http = http): Promise<LinkedKey[]> =>
	linkedOf(await dmmCall('/api/sponsor/provider-key', 'Linking the key', { method: 'POST', body: { service, apiKey: apiKey.trim() }, sponsor }, fetcher));
export const unlinkKey = async (sponsor: string, service: TorznabLiveService, fetcher: Http = http): Promise<LinkedKey[]> =>
	linkedOf(await dmmCall('/api/sponsor/provider-key', 'Unlinking the key', { method: 'DELETE', body: { service }, sponsor }, fetcher));

interface Budget {
	used: number;
	limit: number;
	freesAt: number | null;
}
/** Today's Newznab grabs in one line, and when a full budget frees up. The window rolls over 24 hours. */
export async function fetchGrabs(sponsor: string, now: number = Date.now(), fetcher: Http = http): Promise<string> {
	const usage = await dmmCall<{ grabs?: Budget; burst?: Budget; failed?: Budget }>('/api/newznab/usage', 'Reading the grab count', { sponsor }, fetcher);
	if (!usage.grabs) throw new Error('The grab count could not be read.');
	const { used, limit } = usage.grabs;
	const full = [usage.grabs, usage.burst, usage.failed].filter((budget): budget is Budget => Boolean(budget && budget.used >= budget.limit));
	const text = `${Math.min(used, limit)} of ${limit} grabs used in 24 hours`;
	if (!full.length) return text;
	if (full.some(({ freesAt }) => !freesAt)) return `${text}; paused for now`;
	const minutes = Math.max(1, Math.ceil((Math.max(...full.map(({ freesAt }) => freesAt!)) - now) / 60_000));
	return `${text}; next in ${minutes < 60 ? `${minutes} min` : `${Math.ceil(minutes / 60)} h`}`;
}

/** Radarr's and Sonarr's SABnzbd form. `token` is the permanent Real-Debrid API token; `key` lifts it to a sponsor's allowance. */
export interface SabForm {
	host: string;
	port: string;
	ssl: boolean;
	urlBase: string;
	apiKey: string;
}
export const isDmmKey = (key: string): boolean => /^[0-9a-f]{64}$/.test(key);
export function sabForm(mountRoot: string, token: string, key: string): SabForm {
	const [, scheme, host, port] = /^(https?):\/\/(\[[^\]]+\]|[^:/]+)(?::(\d+))?/.exec(DMM_ORIGIN)!;
	const ssl = scheme === 'https';
	const rd = token.trim();
	return { host, port: port ?? (ssl ? '443' : '80'), ssl, urlBase: sabUrlBase(mountRoot), apiKey: rd && isDmmKey(key.trim()) ? `${rd}${SAB_KEY_SEPARATOR}${key.trim()}` : rd };
}
export const SAB_CATEGORIES = ['*', 'movies', 'tv', 'sonarr', 'radarr', 'anime'];

export interface Check {
	/** Null when the check could not run, which says nothing about what it checks. */
	ok: boolean | null;
	text: string;
}
/** DMM web's two checks: Real-Debrid on the token, and the download client as Radarr will ask it. */
export async function testSab(mountRoot: string, token: string, key: string, fetcher: Http = http): Promise<{ token: Check; service: Check; categories: string[] }> {
	const form = sabForm(mountRoot, token, key);
	const checkToken = async (): Promise<Check> => {
		const answer = await dmmCall<{ valid?: boolean; username?: string; premium?: boolean }>('/api/realdebrid/validate-token', 'The token check', { method: 'POST', body: { token: token.trim() } }, fetcher).catch(() => null);
		if (answer?.valid === true) return { ok: answer.premium !== false, text: answer.premium === false ? `${answer.username} is not premium, so grabs will fail` : `Real-Debrid accepted the token (${answer.username})` };
		return answer?.valid === false ? { ok: false, text: 'Real-Debrid did not accept this token' } : { ok: null, text: 'Could not check the token right now' };
	};
	let categories: string[] = [];
	const checkService = async (): Promise<Check> => {
		try {
			const answer = await dmmCall<{ status?: boolean; error?: string; config?: { misc?: { complete_dir?: string; categories?: unknown[] } } }>(`/${form.urlBase}/api?mode=get_config&apikey=${encodeURIComponent(form.apiKey)}`, 'The download client', {}, fetcher);
			if (answer.status === false) return { ok: false, text: answer.error ?? 'The download client refused the key' };
			const misc = answer.config?.misc;
			if (!misc) return { ok: false, text: 'The download client gave an unexpected answer' };
			categories = Array.isArray(misc.categories) ? misc.categories.map(String) : [];
			return { ok: true, text: `Imports are read from ${misc.complete_dir || '(no mount set)'}` };
		} catch (error) {
			return { ok: false, text: error instanceof Error ? error.message : String(error) };
		}
	};
	const [checkedToken, service] = await Promise.all([checkToken(), checkService()]);
	return { token: checkedToken, service, categories };
}

export const PLUGINS = [
	{ name: 'RD zurg', account: 'Real-Debrid', emby: 'Emby.Plugin.RdZurg.dll' },
	{ name: 'AD zurg', account: 'AllDebrid', emby: 'Emby.Plugin.AdZurg.dll' },
	{ name: 'TB zurg', account: 'TorBox', emby: 'Emby.Plugin.TbZurg.dll' },
	{ name: 'PM zurg', account: 'Premiumize', emby: 'Emby.Plugin.PmZurg.dll' },
	{ name: 'OC zurg', account: 'Offcloud', emby: 'Emby.Plugin.OcZurg.dll' },
	{ name: 'DL zurg', account: 'Debrid-Link', emby: 'Emby.Plugin.DlZurg.dll' },
	{ name: 'NZB zurg', account: 'Usenet', emby: null },
] as const;
export const EMBY_FOLDERS = [
	['Docker', '/config/plugins'],
	['Linux', '/var/lib/emby/plugins'],
	['Windows', '%AppData%\\Emby-Server\\programdata\\plugins'],
	['macOS', '~/.config/emby-server/plugins'],
] as const;

export interface EmbyPlugin {
	version: string;
	sha256: string;
}
/** The published plugins, by file name. */
export async function fetchEmbyPlugins(apiKey: string, fetcher: Http = http): Promise<Record<string, EmbyPlugin>> {
	const res = await fetcher(`${DMM_ORIGIN}/api/emby-plugins/catalog.json`, { headers: { 'x-api-key': apiKey } });
	const rows = res.status === 200 ? await res.json() : [];
	return Object.fromEntries((Array.isArray(rows) ? (rows as Partial<EmbyPlugin & { assembly: string }>[]) : []).flatMap(({ assembly, version, sha256 }) => (assembly && version && sha256 ? [[assembly, { version, sha256 }]] : [])));
}

type Download = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }>;
/** One Emby plugin's bytes. The key goes in a header, so no copied link carries it. */
export async function downloadEmbyPlugin(assembly: string, apiKey: string, fetcher: Download = fetch as unknown as Download): Promise<Uint8Array> {
	const res = await fetcher(`${DMM_ORIGIN}/api/emby-plugins/${assembly}`, { headers: { 'x-api-key': apiKey } });
	if (res.status === 200) return new Uint8Array(await res.arrayBuffer());
	if (res.status === 404) throw new Error('That plugin has not been published yet.');
	const { error } = ((await res.json().catch(() => null)) ?? {}) as { error?: string };
	throw new Error(error ?? `The download failed (${res.status}).`);
}
/** DMM web's /emby commands. The key is asked for once, so none of them holds it. */
export const embyCommands = (assembly: string) => ({
	download: `read -rs DMM_API_KEY && export DMM_API_KEY\ncurl -fLOJ -H "X-Api-Key: $DMM_API_KEY" ${DMM_ORIGIN}/api/emby-plugins/${assembly}`,
	checksum: `curl -fsS -H "X-Api-Key: $DMM_API_KEY" ${DMM_ORIGIN}/api/emby-plugins/${assembly}.sha256 | shasum -a 256 -c`,
	docker: `docker cp ${assembly} emby:/config/plugins/\ndocker restart emby`,
	linux: `sudo install -m 644 ${assembly} /var/lib/emby/plugins/\nsudo systemctl restart emby-server`,
});
