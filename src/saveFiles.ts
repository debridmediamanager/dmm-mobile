import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

/** Saving into a folder the user picks: Android phones and tablets (a TV has no folder picker). Only discovery's screens use this. */
export const canSaveFiles = Platform.OS === 'android' && !Platform.isTV;

/** null when the picker was closed. */
export async function pickFolder(): Promise<Directory | null> {
	try {
		return await Directory.pickDirectoryAsync();
	} catch (error) {
		if (/cancel/i.test(error instanceof Error ? error.message : String(error))) return null;
		throw error;
	}
}

/** A file name every Android folder takes. */
export const safeName = (name: string): string => {
	const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
	const dot = clean.lastIndexOf('.');
	const extension = dot > 0 && clean.length - dot <= 10 ? clean.slice(dot) : '';
	return `${clean.slice(0, clean.length - extension.length).slice(0, 150).trim() || 'file'}${extension}`;
};

/** Written in the cache first, under its final name: a folder never holds half a file, and one of the same name is replaced. */
export async function saveInto(folder: Directory, name: string, write: (file: File) => Promise<void>): Promise<void> {
	const work = new Directory(Paths.cache, 'saving', String(Date.now()));
	work.create({ intermediates: true, idempotent: true });
	try {
		const file = new File(work, safeName(name));
		await write(file);
		await file.copy(folder, { overwrite: true });
	} finally {
		work.delete();
	}
}

export const saveText = (folder: Directory, name: string, text: string): Promise<void> => saveInto(folder, name, async (file) => file.write(text));

export interface ByteRange {
	url: string;
	start: number;
	/** Inclusive, as in a Range header. */
	end: number;
}
type StreamFetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<unknown> } } | null }>;

/** A server that ignores the range would send the whole archive: anything but 206 with exactly these bytes fails. */
export class RangeMismatch extends Error {}

export async function readRange(range: ByteRange, onBytes: (bytes: Uint8Array) => Promise<void> | void, signal?: AbortSignal, fetcher: StreamFetch = fetch as unknown as StreamFetch): Promise<void> {
	const response = await fetcher(range.url, { headers: { Range: `bytes=${range.start}-${range.end}` }, signal });
	const reader = response.body?.getReader();
	if (response.status !== 206 || !reader) {
		await reader?.cancel().catch(() => undefined);
		throw new RangeMismatch(`The provider answered ${response.status} instead of this part of the file.`);
	}
	const expected = range.end - range.start + 1;
	let got = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value) continue;
		got += value.length;
		if (got > expected) {
			await reader.cancel().catch(() => undefined);
			break;
		}
		await onBytes(value);
	}
	if (got !== expected) throw new RangeMismatch('The provider sent a different part of the file.');
}
