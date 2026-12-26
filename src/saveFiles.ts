import { Directory, File, FileMode, Paths } from 'expo-file-system';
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

const split = (name: string): [base: string, extension: string] => {
	const dot = name.lastIndexOf('.');
	const at = dot > 0 && name.length - dot <= 10 ? dot : name.length;
	return [name.slice(0, at), name.slice(at)];
};
/** A file name every Android folder takes. */
export const safeName = (name: string): string => {
	const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
	const [base, extension] = split(clean);
	return `${base.slice(0, 150).trim() || 'file'}${extension}`;
};

/** This device could not keep the file (full, or the folder is gone): no other source would help. */
export class NotStored extends Error {}
const onDisk = async <T>(work: () => T | Promise<T>): Promise<T> => {
	try {
		return await work();
	} catch (error) {
		throw new NotStored(`The file could not be stored on this device: ${error instanceof Error ? error.message : String(error)}`);
	}
};

let works = 0;
/** A cache folder for one file, so two of one name never meet. */
async function workFolder(): Promise<Directory> {
	const work = new Directory(Paths.cache, 'saving', `${Date.now()}-${++works}`);
	await onDisk(() => work.create({ intermediates: true, idempotent: true }));
	return work;
}
/** A file for another app, which reads it when it likes: it stays until the system clears the cache. */
export async function handOver(name: string, text: string): Promise<File> {
	const file = new File(await workFolder(), safeName(name));
	await onDisk(() => file.write(text));
	return file;
}
/** A file in the cache, gone once `use` is done with it. */
export async function withCacheFile(name: string, write: (file: File) => Promise<void>, use: (file: File) => Promise<void>): Promise<void> {
	const work = await workFolder();
	try {
		const file = new File(work, safeName(name));
		await write(file);
		await use(file);
	} finally {
		work.delete();
	}
}

/**
 * Written in the cache first, so a download that fails leaves nothing in the folder. A taken name gets a number: Android
 * would delete whatever has it, a whole folder too, to overwrite it.
 */
export const saveInto = (folder: Directory, name: string, write: (file: File) => Promise<void>): Promise<void> =>
	withCacheFile(name, write, (file) => onDisk(async () => {
		const [base, extension] = split(safeName(name));
		for (let copy = 2; ; copy++) {
			try {
				return await file.copy(folder, { overwrite: false });
			} catch (error) {
				if (copy > 999 || !/already exists/i.test(error instanceof Error ? error.message : String(error))) throw error;
				file.rename(`${base} (${copy})${extension}`);
			}
		}
	}));

export const saveText = (folder: Directory, name: string, text: string): Promise<void> => saveInto(folder, name, async (file) => file.write(text));

export interface ByteRange {
	url: string;
	start: number;
	/** Inclusive, as in a Range header. */
	end: number;
}
type Streamed = { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<unknown> } } | null;
type StreamFetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; body: Streamed }>;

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

/** A range's bytes in memory, for the few header bytes a book is found by. */
export async function rangeBytes(url: string, start: number, end: number): Promise<Uint8Array> {
	const out = new Uint8Array(end - start + 1);
	let at = 0;
	await readRange({ url, start, end }, (bytes) => {
		out.set(bytes, at);
		at += bytes.length;
	});
	return out;
}

/** Fills a file from ranges or a response body and copies it into `folder` only after `check` accepted its size and md5. */
export const saveChecked = (
	folder: Directory,
	name: string,
	fill: (write: { ranges(ranges: readonly ByteRange[]): Promise<void>; body(response: { body?: unknown }): Promise<void> }) => Promise<void>,
	check: (size: number, md5: string) => void,
	onBytes?: (count: number) => void,
	signal?: AbortSignal
): Promise<void> =>
	saveInto(folder, name, async (file) => {
		const handle = await onDisk(() => (file.create(), file.open(FileMode.WriteOnly)));
		let written = 0;
		const put = async (bytes: Uint8Array) => {
			await onDisk(() => handle.writeBytes(bytes));
			onBytes?.((written += bytes.length));
		};
		try {
			await fill({
				ranges: async (ranges) => {
					for (const range of ranges) await readRange(range, put, signal);
				},
				body: async (response) => {
					const reader = (response.body as Streamed)?.getReader();
					if (!reader) throw new Error('The download was empty.');
					for (;;) {
						if (signal?.aborted) {
							await reader.cancel().catch(() => undefined);
							throw new Error('Stopped');
						}
						const { done, value } = await reader.read();
						if (done) return;
						if (value) await put(value);
					}
				},
			});
		} finally {
			handle.close();
		}
		check(file.size, await onDisk(() => file.digest('MD5')));
	});
