import { EXTERNAL_SOURCE_SETTINGS, transformExternalStream, type ExternalSource } from './web/hooks/useExternalSources';
import type { SearchResult } from './web/services/mediasearch';
import { searchToken } from './searchToken';
import { DMM_ORIGIN } from './tvLink';
import { webPrefs, type PrefName } from './webPrefs';

/** The Stremio addons DMM web adds to its own results, asked from this device; the Tor ones through DMM. None gets a login. */
export type { ExternalSource };

export type FetchJson = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

export const enabledSources = (): ExternalSource[] =>
	EXTERNAL_SOURCE_SETTINGS.filter(({ key }) => webPrefs.on(key.slice('settings:'.length) as PrefName)).map(({ source }) => source);

const TIMEOUT_MS = 10_000;
const TOR_TIMEOUT_MS = 30_000;

/** What MediaFusion's addresses carry: its own encoding of these search settings, the ones DMM web sends. */
const MEDIAFUSION = 'https://mediafusion.elfhosted.com';
const MEDIAFUSION_CONFIG = {
	streaming_provider: null,
	selected_catalogs: [],
	selected_resolutions: ['4k', '2160p', '1440p', '1080p', '720p', '576p', '480p', '360p', '240p', null],
	enable_catalogs: true,
	enable_imdb_metadata: false,
	max_size: 'inf',
	max_streams_per_resolution: 10,
	torrent_sorting_priority: ['language', 'cached', 'resolution', 'quality', 'size', 'seeders', 'created_at'].map((key) => ({ key, direction: 'desc' })),
	show_full_torrent_name: true,
	show_language_country_flag: false,
	nudity_filter: ['Disable'],
	certification_filter: ['Disable'],
	language_sorting: [
		...'English,Tamil,Hindi,Malayalam,Kannada,Telugu,Chinese,Russian,Arabic,Japanese,Korean,Taiwanese,Latino,French,Spanish,Portuguese,Italian,German,Ukrainian,Polish,Czech,Thai,Indonesian,Vietnamese,Dutch,Bengali,Turkish,Greek,Swedish,Romanian,Hungarian,Finnish,Norwegian,Danish,Hebrew,Lithuanian,Punjabi,Marathi,Gujarati,Bhojpuri,Nepali,Urdu,Tagalog,Filipino,Malay,Mongolian,Armenian,Georgian'.split(','),
		null,
	],
	quality_filter: ['BluRay/UHD', 'WEB/HD', 'DVD/TV/SAT', 'CAM/Screener', 'Unknown'],
	api_password: null,
	mediaflow_config: null,
	rpdb_config: null,
	live_search_streams: false,
	contribution_streams: false,
	mdblist_config: null,
};
let mediafusionKey: string | null = null;

async function within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), ms);
	try {
		return await work(controller.signal);
	} finally {
		clearTimeout(timer);
	}
}

async function baseOf(source: ExternalSource, fetcher: FetchJson): Promise<string> {
	if (source.startsWith('torrentio')) return 'https://torrentio.strem.fun/realdebrid=real-debrid-key';
	if (source.startsWith('peerflix')) return 'https://addon.peerflix.mov/realdebrid=real-debrid-key';
	mediafusionKey ??= await within(TIMEOUT_MS, async (signal) => {
		const res = await fetcher(`${MEDIAFUSION}/encrypt-user-data`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(MEDIAFUSION_CONFIG), signal });
		return ((await res.json()) as { encrypted_str?: string }).encrypted_str ?? null;
	});
	if (!mediafusionKey) throw new Error('MediaFusion gave no key');
	return `${MEDIAFUSION}/${mediafusionKey}`;
}

/** One addon's releases of a film, or of one episode (`tt…:season:episode`). A failure rejects: it is not an empty answer. */
export async function askSource(source: ExternalSource, imdbId: string, episode: { season: number; episode: number } | null, fetcher: FetchJson = fetch as unknown as FetchJson): Promise<SearchResult[]> {
	const base = await baseOf(source, fetcher);
	const url = `${base}/stream/${episode ? `series/${imdbId}:${episode.season}:${episode.episode}` : `movie/${imdbId}`}.json`;
	const tor = source.endsWith('-tor');
	let target = url;
	if (tor) {
		const [dmmProblemKey, solution] = await searchToken.get();
		target = `${DMM_ORIGIN}/api/proxy/stream?${new URLSearchParams({ url, service: source, dmmProblemKey, solution })}`;
	}
	const body = await within(tor ? TOR_TIMEOUT_MS : TIMEOUT_MS, async (signal) => {
		const res = await fetcher(target, { signal });
		if (!res.ok) throw new Error(`${source} answered ${res.status}`);
		return (await res.json()) as { streams?: unknown[] };
	});
	return (body.streams ?? []).flatMap((stream) => {
		const row = transformExternalStream(stream, source);
		return row ? [{ ...row, imdbId }] : [];
	});
}
