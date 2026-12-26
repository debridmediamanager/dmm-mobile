export const PROVIDERS = ['rd', 'ad', 'tb', 'pm', 'oc', 'dl', 'pt'] as const;

export type ProviderId = (typeof PROVIDERS)[number];
export type LibraryStatus = 'waiting' | 'downloading' | 'finished' | 'error';
export type SortMode = 'newest' | 'oldest' | 'title' | 'size' | 'progress' | 'status';
export type MediaType = 'movie' | 'tv' | 'other';

export interface ProviderMeta {
	id: ProviderId;
	label: string;
	credentialLabel: string;
	color: string;
	/** The provider page where a user finds the key to paste. */
	keyUrl: string;
}

export const PROVIDER_META: Record<ProviderId, ProviderMeta> = {
	rd: {
		id: 'rd',
		label: 'Real-Debrid',
		credentialLabel: 'API token',
		color: '#b5d496',
		keyUrl: 'https://real-debrid.com/apitoken',
	},
	ad: {
		id: 'ad',
		label: 'AllDebrid',
		credentialLabel: 'API key',
		color: '#fbc730',
		keyUrl: 'https://alldebrid.com/apikeys/',
	},
	tb: {
		id: 'tb',
		label: 'TorBox',
		credentialLabel: 'API token',
		color: '#4f46e5',
		keyUrl: 'https://torbox.app/settings',
	},
	pm: {
		id: 'pm',
		label: 'Premiumize',
		credentialLabel: 'API key',
		color: '#aa0000',
		keyUrl: 'https://www.premiumize.me/account',
	},
	oc: {
		id: 'oc',
		label: 'Offcloud',
		credentialLabel: 'API key',
		color: '#f97316',
		keyUrl: 'https://offcloud.com/#/account',
	},
	dl: {
		id: 'dl',
		label: 'Debrid-Link',
		credentialLabel: 'API token',
		color: '#38bdf8',
		keyUrl: 'https://debrid-link.com/webapp/apikey',
	},
	pt: {
		id: 'pt',
		label: 'put.io',
		credentialLabel: 'OAuth token',
		color: '#d946ef',
		keyUrl: 'https://help.put.io/en/articles/5972538-how-to-get-an-oauth-token-from-put-io',
	},
};

export interface LibraryFile {
	id: string;
	name: string;
	size: number;
	/** A provider link is filled only by a user-triggered detail request. */
	link?: string;
	path?: string;
	selected?: boolean;
}

export interface LibraryItem {
	/** Local sample data. A real release can have the same provider, hash and title. */
	demo?: boolean;
	id: string;
	provider: ProviderId;
	title: string;
	filename: string;
	hash: string;
	/** TorBox: other hashes it files this torrent under. */
	altHashes?: string[];
	size: number;
	progress: number;
	status: LibraryStatus;
	serviceStatus: string;
	added: string;
	files: LibraryFile[];
	/** True when the provider can expose a more complete detail row. */
	filesLoaded?: boolean;
	/** A waiting RD item can require an explicit file selection. */
	needsFileSelection?: boolean;
	kind?: 'torrent' | 'web' | 'usenet' | 'transfer' | 'folder' | 'file' | 'cloud';
	seeders?: number;
	/** Bytes per second while downloading. */
	speed?: number;
	/** RD reinserts any row, TorBox reannounces active torrents, AllDebrid restarts failed magnets. */
	reinsertable?: boolean;
	/** The provider no longer serves it: RD finished with no links, AllDebrid status 11. */
	uncached?: boolean;
	/** Real-Debrid's detail showed a link of its own for every selected file: proof that all of them are there. */
	linked?: boolean;
	/** What is wrong with its files, when the provider's detail shows it. */
	notice?: string;
}

export interface ProviderFailure {
	provider: ProviderId;
	message: string;
	code?: string;
}

export interface ProviderAccount {
	connected: boolean;
	label?: string;
}

export type ProviderTokens = Partial<Record<ProviderId, string>>;

export const statusLabel = (status: LibraryStatus): string =>
	status[0].toUpperCase() + status.slice(1);

export const providerFromItemId = (id: string): ProviderId | null => {
	const prefix = id.split(':', 1)[0];
	return PROVIDERS.includes(prefix as ProviderId) ? (prefix as ProviderId) : null;
};
