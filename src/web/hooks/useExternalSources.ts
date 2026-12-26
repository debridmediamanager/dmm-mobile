// Copied from dmm src/hooks/useExternalSources.ts by tools/vendor-web.mjs. Do not edit here.
import { FileData, SearchResult, hasSubstantialTitle } from '../services/mediasearch';
import { normalizeHash } from '../utils/extractHashes';

// Addons render size as "💾 4.5 GB", but units vary between decimal (GB) and
// binary (GiB), and some locales use a comma decimal separator. Returns MB.
export function parseSizeToMb(text?: string): number {
	if (!text) return 0;
	const match = text.match(/💾\s*([\d.,]+)\s*(T|G|M)i?B/i);
	if (!match) return 0;
	const raw = match[1];
	// "1,234.5" uses commas as thousand separators; "4,5" uses one as the decimal point
	const value = parseFloat(raw.includes('.') ? raw.replace(/,/g, '') : raw.replace(',', '.'));
	if (!isFinite(value)) return 0;
	const unit = match[2].toUpperCase();
	if (unit === 'T') return value * 1024 * 1024;
	if (unit === 'G') return value * 1024;
	return value;
}

// Only addons that need no key of the user's. Comet and TorrentsDB were sent the
// user's Real-Debrid key, which they can use from their own servers: a second IP
// on an account Real-Debrid allows on one.
export type ExternalSource =
	'torrentio' | 'mediafusion' | 'peerflix' | 'torrentio-tor' | 'mediafusion-tor' | 'peerflix-tor';

/** How long an addon may take. Its rows join the list whenever they arrive. */
const ADDON_TIMEOUT_MS = 10000;

/**
 * Single source of truth for which addons a search queries.
 * `defaultEnabled` must stay in step with the settings screen - the Tor variants
 * are opt-in there, so they are opt-in here.
 */
export const EXTERNAL_SOURCE_SETTINGS: {
	key: string;
	source: ExternalSource;
	defaultEnabled: boolean;
}[] = [
	{ key: 'settings:enableTorrentio', source: 'torrentio', defaultEnabled: true },
	// Off since 2026-12-24, when it answered every title with an empty list
	{ key: 'settings:enableMediaFusion', source: 'mediafusion', defaultEnabled: false },
	{ key: 'settings:enablePeerflix', source: 'peerflix', defaultEnabled: true },
	{ key: 'settings:enableTorrentioTor', source: 'torrentio-tor', defaultEnabled: false },
	{ key: 'settings:enableMediaFusionTor', source: 'mediafusion-tor', defaultEnabled: false },
	{ key: 'settings:enablePeerflixTor', source: 'peerflix-tor', defaultEnabled: false },
];

/**
 * One addon stream as a search row: the torrent name, its size, its hash and the
 * file the stream plays. Null for a stream with no hash or no usable title.
 */
export function transformExternalStream(stream: any, source: string): SearchResult | null {
	let cleanTitle = '';

	if (source === 'torrentio' || source === 'peerflix') {
		// Parse Torrentio/Peerflix format
		cleanTitle = stream.title || stream.name || '';
		const titleParts = cleanTitle.split('\n');
		if (titleParts.length > 1) {
			cleanTitle = titleParts[0].trim();
		}
	} else {
		// Parse MediaFusion format
		if (stream.description) {
			const lines = stream.description.split('\n');
			if (lines.length > 0) {
				cleanTitle = lines[0]
					.replace(/^\[TORRENT🧲\]\s*/, '')
					.replace(/^📂\s*/, '')
					.replace(/^📄\s*/, '')
					.trim();
			}
		}
		if (!cleanTitle) {
			cleanTitle = stream.behaviorHints?.filename || stream.name || '';
		}
	}

	// Prefer the exact byte count when the addon reports one, then fall back to
	// the 💾 field on either the title or the description. Addons are
	// inconsistent about which of the two carries it, and some (Peerflix on
	// non-cached results) omit it entirely - those land on 0 and get repaired
	// by the debrid availability check.
	const videoSize = stream.behaviorHints?.videoSize;
	const fileSize = videoSize
		? videoSize / (1024 * 1024)
		: parseSizeToMb(stream.title) || parseSizeToMb(stream.description);

	// Debrid-resolving addons drop infoHash and hand out an opaque playback
	// URL, but the hash is still recoverable from the URL path or bingeGroup.
	const hashFromUrl = stream.url?.match(/\/([a-fA-F0-9]{40})\//)?.[1];
	const hashFromBingeGroup = stream.behaviorHints?.bingeGroup?.match(/[a-fA-F0-9]{40}/)?.[0];
	const hash = normalizeHash(hashFromUrl || stream.infoHash || hashFromBingeGroup || '');

	if (!hash) return null;
	if (!hasSubstantialTitle(cleanTitle)) return null;

	const filename = stream.behaviorHints?.filename || cleanTitle;
	const files: FileData[] = [];
	if (filename) {
		files.push({
			fileId: stream.fileIdx || 0,
			filename: filename,
			filesize: stream.behaviorHints?.videoSize || fileSize * 1024 * 1024,
		});
	}

	return {
		title: cleanTitle,
		fileSize: fileSize,
		hash: hash,
		rdAvailable: false,
		adAvailable: false,
		tbAvailable: false,
		pmAvailable: false,
		ocAvailable: false,
		dlAvailable: false,
		files: files,
		noVideos: false,
		medianFileSize: fileSize,
		biggestFileSize: fileSize,
		videoCount: 1,
		imdbId: '',
	};
}
