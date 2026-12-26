import { addRuns } from './addRuns';
import { inTurn, mayTakeOut, moment } from './addTurns';
import { sameLogin } from './dmmCall';
import { flattenAdFiles, providerCall, ProviderApiError } from './providerApi';
import type { BookRecord } from './webStubs/services/books/catalog';
import { BookNotFoundError, samePath, type RangeReader, type Span } from './web/services/books/locate';
import { locateRarFile } from './web/services/books/rar';
import { magnetForHash } from './validation';

/**
 * Reads one book out of a collection on Real-Debrid or AllDebrid, as DMM web does (its realDebridBooks.ts and
 * allDebridClient.ts): the collection is added for a moment and taken out again. Only what this added is ever deleted.
 * It goes in with the service's other adds: first the service's line, then the release's turn, never the other way round.
 */
export interface OpenBook {
	span: Span;
	/** Takes the collection out again, once the last byte was read. */
	release: () => Promise<void>;
}
type Wait = (ms: number) => Promise<unknown>;
const sleep: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class NotCachedError extends Error {}
/** Between two steps: after Stop nothing more is added, asked for or read. */
export function unlessStopped(signal?: AbortSignal): void {
	if (signal?.aborted) throw new Error('Stopped');
}

interface RdInfo {
	id: string;
	hash: string;
	status: string;
	links?: string[];
	files?: { path: string; bytes: number; selected: number }[];
}

/** A new id can answer 404 for a moment. Every file is selected: one alone would start a download of an ebook collection. */
async function rdCollection(token: string, id: string, hash: string, wait: Wait, signal?: AbortSignal): Promise<RdInfo> {
	let selected = false;
	for (let attempt = 0; attempt < 8; attempt++) {
		if (attempt) await wait(400);
		unlessStopped(signal);
		try {
			const info = await providerCall.rd<RdInfo>(token, `torrents/info/${id}`);
			if (info.id !== id || info.hash?.toLowerCase() !== hash) throw new BookNotFoundError('The collection does not match');
			if (info.status === 'downloaded') return info;
			if (info.status === 'waiting_files_selection') {
				if (!selected) {
					await providerCall.rd(token, `torrents/selectFiles/${id}`, { files: 'all' });
					selected = true;
				}
			} else if (info.status !== 'magnet_conversion' && info.status !== 'queued') break;
		} catch (error) {
			if (!(error instanceof ProviderApiError && error.status === 404)) throw error;
		}
	}
	throw new NotCachedError('Real-Debrid no longer has this collection cached.');
}

async function openRd(token: string, book: BookRecord, read: RangeReader, warn: () => void, wait: Wait, signal?: AbortSignal, still?: () => boolean): Promise<OpenBook> {
	const hash = book.btih.toLowerCase();
	// Real-Debrid gives every add an id of its own, whatever the account holds: this one is ours to delete.
	const { id } = await addRuns.single('rd', async () => {
		unlessStopped(signal);
		sameLogin(still);
		return providerCall.rd<{ id?: unknown }>(token, 'torrents/addMagnet', { magnet: magnetForHash(hash) });
	});
	if (typeof id !== 'string' || !/^[a-z0-9]+$/i.test(id)) throw new Error('Real-Debrid returned no torrent id.');
	let released: Promise<void> | undefined;
	const release = () => (released ??= providerCall.rd(token, `torrents/delete/${id}`, undefined, 'DELETE').then(() => undefined, warn));
	try {
		const info = await rdCollection(token, id, hash, wait, signal);
		unlessStopped(signal);
		if (info.links?.length !== 1 || !info.files?.length || info.files.some((file) => file.selected !== 1)) throw new BookNotFoundError('Expected one link for the complete collection');
		const [file, ...others] = info.files.filter((entry) => samePath(entry.path, book.path));
		if (!file || others.length || !Number.isSafeInteger(file.bytes) || file.bytes <= 0 || (!book.member && file.bytes !== book.size)) throw new BookNotFoundError('Real-Debrid lists this collection differently.');
		const { download, filesize, filename } = await providerCall.rd<{ download?: string; filesize?: number; filename?: string }>(token, 'unrestrict/link', { link: info.links[0] });
		if (!download || !isHttps(download) || !Number.isSafeInteger(filesize) || filesize! < file.bytes) throw new BookNotFoundError('Real-Debrid returned no usable link.');
		const part = { url: download, size: filesize! };
		if (info.files.length === 1 && filesize === file.bytes) return { span: { parts: [part], start: 0, length: filesize }, release };
		if (!/\.rar$/i.test(filename ?? '')) throw new BookNotFoundError('Expected a stored RAR');
		return { span: await locateRarFile(part, book.path, file.bytes, read, book.rdHeaderOffset), release };
	} catch (error) {
		await release();
		throw error;
	}
}

interface AdMagnet {
	id: number;
	hash: string;
	status?: string;
	statusCode?: number;
	uploadDate?: number;
}
const UNAVAILABLE = 'AllDebrid could not prepare this book. Try again later.';
const adReady = (row: AdMagnet) => row.statusCode === 4 && row.status === 'Ready';

/** The only row of this hash. Two, or a partial list, cannot say which is ours. */
async function adRow(token: string, hash: string): Promise<{ row?: AdMagnet; ids: Set<number> }> {
	const { magnets, fullsync } = await providerCall.ad<{ magnets?: AdMagnet[]; fullsync?: boolean }>(token, 'magnet/status', { _fresh: String(Date.now()) });
	if (fullsync === false || !Array.isArray(magnets) || magnets.some((row) => !Number.isSafeInteger(row?.id) || typeof row.hash !== 'string')) throw new Error(UNAVAILABLE);
	const rows = magnets.filter((row) => row.hash.toLowerCase() === hash);
	if (rows.length > 1) throw new Error(UNAVAILABLE);
	return { row: rows[0], ids: new Set(magnets.map((row) => row.id)) };
}

/** AllDebrid collections in the library only to read a book from. Two books of one collection share it, and the last one read takes it out. */
const temporary = new Map<string, { id: number; readers: number; takeOut(): Promise<void> }>();

async function openAd(token: string, book: BookRecord, warn: () => void, signal?: AbortSignal, still?: () => boolean): Promise<OpenBook> {
	const hash = book.btih.toLowerCase();
	let added: NonNullable<ReturnType<typeof temporary.get>> | undefined;
	// In turn with every add of this collection: one made by hand meanwhile makes it the user's.
	const leave = () =>
		inTurn('ad', hash, async () => {
			if (!added || --added.readers) return;
			if (temporary.get(hash) === added) temporary.delete(hash);
			await added.takeOut();
		});
	try {
		const id = await addRuns.single('ad', () => inTurn('ad', hash, async () => {
			unlessStopped(signal);
			sameLogin(still);
			const listedAt = moment();
			const { row: existing, ids } = await adRow(token, hash);
			unlessStopped(signal);
			if (existing) {
				// In the library already: used, never deleted, unless it is there for another book alone.
				if (!adReady(existing)) throw new Error('This collection is not ready in your AllDebrid library.');
				const other = temporary.get(hash);
				if (other?.id === existing.id) (added = other).readers++;
				return existing.id;
			}
			sameLogin(still);
			const start = Math.floor(Date.now() / 1000);
			const { magnets } = await providerCall.ad<{ magnets?: { id: number; hash: string; ready?: boolean; error?: unknown }[] }>(token, 'magnet/upload', { 'magnets[]': magnetForHash(hash) });
			const end = Math.floor(Date.now() / 1000);
			const upload = magnets?.[0];
			if (!upload || magnets!.length !== 1 || upload.error || upload.hash?.toLowerCase() !== hash || !Number.isSafeInteger(upload.id) || ids.has(upload.id)) throw new Error(UNAVAILABLE);
			const { id } = upload;
			// AllDebrid reuses ids, deleted ones too: only a row stamped during this upload is known to be ours.
			const { row } = await adRow(token, hash)
				.catch(() => adRow(token, hash))
				.catch((error) => {
					warn();
					throw error;
				});
			if (!row || row.id !== id) {
				warn();
				throw new Error(UNAVAILABLE);
			}
			const stamp = row.uploadDate;
			if (Number.isSafeInteger(stamp) && stamp! >= start && stamp! <= end) {
				const takeOut = async () => {
					const { row: now } = await adRow(token, hash);
					if (now?.id !== id || now.uploadDate !== stamp) return;
					if (mayTakeOut('ad', hash, `ad:${id}`, listedAt)) await providerCall.ad(token, 'magnet/delete', { id: String(id) });
					else warn();
				};
				temporary.set(hash, (added = { id, readers: 1, takeOut }));
			} else warn();
			unlessStopped(signal);
			if (upload.ready !== true) throw new NotCachedError('AllDebrid no longer has this collection cached.');
			if (!adReady(row)) throw new Error(UNAVAILABLE);
			return id;
		}));
		const { magnets } = await providerCall.ad<{ magnets?: { id: string | number; files?: unknown[]; error?: unknown }[] }>(token, 'magnet/files', { 'id[]': String(id) });
		unlessStopped(signal);
		const listing = magnets?.[0];
		if (!listing || magnets!.length !== 1 || String(listing.id) !== String(id) || listing.error || !Array.isArray(listing.files)) throw new Error(UNAVAILABLE);
		const files = flattenAdFiles(listing.files).filter((file) => samePath(file.name, book.path));
		if (files.length !== 1 || !files[0].link) throw new BookNotFoundError('AllDebrid did not list a unique file for this book.');
		const { link, filesize } = await providerCall.ad<{ link?: string; filesize?: number }>(token, 'link/unlock', { link: files[0].link });
		if (!link || !isHttps(link) || !Number.isSafeInteger(filesize) || filesize! <= 0 || filesize !== files[0].size) throw new Error(UNAVAILABLE);
		let released: Promise<void> | undefined;
		return { span: { parts: [{ url: link, size: filesize! }], start: 0, length: filesize! }, release: () => (released ??= leave().catch(warn)) };
	} catch (error) {
		await leave().catch(warn);
		throw error;
	}
}

function isHttps(link: string): boolean {
	try {
		const url = new URL(link);
		return url.protocol === 'https:' && !url.username && !url.password;
	} catch {
		return false;
	}
}

export const openBook = (provider: 'rd' | 'ad', token: string, book: BookRecord, read: RangeReader, warn: () => void, wait: Wait = sleep, signal?: AbortSignal, still?: () => boolean): Promise<OpenBook> =>
	provider === 'rd' ? openRd(token, book, read, warn, wait, signal, still) : openAd(token, book, warn, signal, still);
