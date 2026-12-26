import { describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, FileMode: {}, Paths: {} }));
import { RangeMismatch, readRange, safeName } from './saveFiles';

const answer = (status: number, ...chunks: number[][]) => {
	const left = chunks.map((chunk) => Uint8Array.from(chunk));
	return vi.fn(async () => ({ status, body: { getReader: () => ({ read: async () => (left.length ? { done: false, value: left.shift() } : { done: true }), cancel: async () => undefined }) } }));
};

describe('saving files', () => {
	it('makes a name every folder takes and keeps the extension of a long one', () => {
		expect(safeName('A/B: "C"?.mkv')).toBe('A B C.mkv');
		expect(safeName('...')).toBe('file');
		expect(safeName(`${'x'.repeat(300)}.epub`)).toBe(`${'x'.repeat(150)}.epub`);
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
