import type { StoredCredential } from './auth';
import type { LibraryItem } from './model';
import { DMM_ORIGIN } from './tvLink';
import { http } from './dmmCall';

/** DMM web's Export links and Generate STRM for one library item. Only discovery's screens use this. */

export interface ExportLink {
	name: string;
	url: string;
}

type Post = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

/** The id DMM's play route takes: a Real-Debrid download link's 13-character content key. */
const rdPlayId = (link: string): string | null => /^https:\/\/real-debrid\.com\/d\/([A-Za-z0-9]{13,})$/.exec(link)?.[1].slice(0, 13) ?? null;

/**
 * Real-Debrid links as DMM's play links, which keep working after a CDN link expires. The play route needs a saved
 * credential, so the login is registered first, as DMM web does.
 */
export async function rdPlayLinks(login: StoredCredential, links: readonly ExportLink[], post: Post = http): Promise<ExportLink[]> {
	const ids = links.map((link) => {
		const id = rdPlayId(link.url);
		if (!id) throw new Error('Real-Debrid returned a link that cannot be exported.');
		return id;
	});
	const { clientId, clientSecret, refresh, token } = login;
	const response = await post(`${DMM_ORIGIN}/api/stremio/cast/saveProfile`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(clientId && clientSecret && refresh ? { clientId, clientSecret, refreshToken: refresh } : { apiKey: token }),
	});
	if (response.status !== 200) throw new Error(`DMM could not prepare Real-Debrid playback (${response.status}).`);
	const { userId } = (await response.json()) as { userId?: unknown };
	if (typeof userId !== 'string' || !userId) throw new Error('DMM could not prepare Real-Debrid playback.');
	return ids.map((id, index) => ({ name: links[index].name, url: `${DMM_ORIGIN}/api/stremio/${encodeURIComponent(userId)}/play/${id}` }));
}

const PLAYS = /\.(mkv|mp4|avi|m4v|mov|wmv|ts|m2ts|webm|mpg|mpeg|flv|vob|mp3|flac|m4a|aac|ogg|opus|wav)$/i;
const leaf = (name: string): string => name.replace(/\\/g, '/').split('/').pop() || name;

/** One .strm per link: "Film.mkv" becomes "Film.strm"; what does not stream keeps its extension ("Film.srt.strm"). Two files never share a name. */
export function strmFiles(links: readonly ExportLink[]): { name: string; text: string }[] {
	const used = new Set<string>();
	return links.map(({ name, url }) => {
		const base = PLAYS.test(name) ? leaf(name).replace(/\.[^.]+$/, '') : leaf(name);
		let unique = base;
		for (let copy = 2; used.has(unique.toLowerCase()); copy++) unique = `${base} (${copy})`;
		used.add(unique.toLowerCase());
		return { name: `${unique}.strm`, text: url };
	});
}

/** DMM web makes .strm files of these two only: the other providers' links expire. */
export const makesStrm = (item: LibraryItem): boolean => item.provider === 'rd' || item.provider === 'ad';
