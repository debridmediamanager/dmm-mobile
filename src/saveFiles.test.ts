import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-file-system', () => import('./test/fakeFiles'));
import type { Directory } from 'expo-file-system';
import { RangeMismatch, readRange, safeName, saveText, withCacheFile } from './saveFiles';
import { Directory as FakeDirectory, disk, faults, resetDisk } from './test/fakeFiles';

const folder = new FakeDirectory('picked') as unknown as Directory;
const picked = () => Object.fromEntries([...disk].filter(([path]) => path.startsWith('picked')));

const answer = (status: number, ...chunks: number[][]) => {
	const left = chunks.map((chunk) => Uint8Array.from(chunk));
	return vi.fn(async () => ({ status, body: { getReader: () => ({ read: async () => (left.length ? { done: false, value: left.shift() } : { done: true }), cancel: async () => undefined }) } }));
};

beforeEach(resetDisk);

describe('saving files', () => {
	it('hands on a cache file once it is written, apart from another of its name, and removes it', async () => {
		const sent: string[] = [];
		const send = (text: string) => withCacheFile('a.nzb', async (file) => file.write(text), async (file) => void sent.push(await file.text()));
		await Promise.all([send('one'), send('two')]);
		expect(sent).toEqual(['one', 'two']);
		expect(disk.size).toBe(0);
	});
	it('makes a name every folder takes and keeps the extension of a long one', () => {
		expect(safeName('A/B: "C"?.mkv')).toBe('A B C.mkv');
		expect(safeName('...')).toBe('file');
		expect(safeName(`${'x'.repeat(300)}.epub`)).toBe(`${'x'.repeat(150)}.epub`);
	});
	it('numbers a taken name, and replaces neither a file nor a folder', async () => {
		disk.set('picked/01. Intro.flac', 'another album').set('picked/Emma', null).set('picked/Emma/notes.txt', 'mine');
		await saveText(folder, '01. Intro.flac', 'new');
		await saveText(folder, '01: Intro.flac', 'newer');
		await saveText(folder, 'Emma', 'book');
		// Alike only once cut to length.
		await saveText(folder, `${'x'.repeat(200)}1.strm`, 'one');
		await saveText(folder, `${'x'.repeat(200)}2.strm`, 'two');
		expect(picked()).toEqual({
			'picked/01. Intro.flac': 'another album',
			'picked/01. Intro (2).flac': 'new',
			'picked/01 Intro.flac': 'newer',
			'picked/Emma': null,
			'picked/Emma/notes.txt': 'mine',
			'picked/Emma (2)': 'book',
			[`picked/${'x'.repeat(150)}.strm`]: 'one',
			[`picked/${'x'.repeat(150)} (2).strm`]: 'two',
		});
	});
	it('says why a copy failed, without trying other names', async () => {
		faults.copy = new Error('No space left on device');
		await expect(saveText(folder, 'a.txt', 'x')).rejects.toThrow('No space left');
		expect(disk.size).toBe(0);
	});
	it('reads exactly the range asked for', async () => {
		const got: number[] = [];
		const fetcher = answer(206, [1, 2], [3]);
		await readRange({ url: 'u', start: 5, end: 7 }, (bytes) => void got.push(...bytes), undefined, fetcher);
		expect(got).toEqual([1, 2, 3]);
		expect(fetcher).toHaveBeenCalledWith('u', { headers: { Range: 'bytes=5-7' }, signal: undefined });
	});
	it('refuses a whole file, a short part and a long part', async () => {
		for (const fetcher of [answer(200, [1, 2, 3]), answer(206, [1]), answer(206, [1, 2, 3, 4])]) {
			await expect(readRange({ url: 'u', start: 0, end: 2 }, () => undefined, undefined, fetcher)).rejects.toBeInstanceOf(RangeMismatch);
		}
	});
});
