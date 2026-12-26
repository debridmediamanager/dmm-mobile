import { readdirSync, readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-file-system', () => import('./test/fakeFiles'));

import { saveFiles } from './deviceFiles';
import { disk, faults, resetDisk } from './test/fakeFiles';

beforeEach(resetDisk);

it('answers once every file is written, and passes on a write that failed', async () => {
	const files = [{ name: 'a.nzb', mimeType: 'application/x-nzb', content: '<nzb/>' }, { name: 'b.dll', mimeType: 'application/octet-stream', content: new Uint8Array([66]) }];
	expect(await saveFiles(files)).toBe(2);
	expect([disk.get('picked/a.nzb'), disk.get('picked/b.dll')]).toEqual(['<nzb/>', 'B']);
	resetDisk();
	faults.write = new Error('No space left on device');
	await expect(saveFiles(files.slice(0, 1))).rejects.toThrow('No space left');
});

// File.write() is asynchronous on every platform (expo-file-system 58; writeSync is the other one): TorBox was sent an NZB, and
// the calendar an .ics, that was still being written. A screen cannot run here, so its source is held to it.
it('waits for every write to a file', () => {
	const src = new URL('./', import.meta.url);
	const sources = ['', 'screens/'].flatMap((folder) => readdirSync(new URL(folder, src)).filter((name) => /(?<!\.test)\.tsx?$/.test(name)).map((name) => folder + name));
	const unawaited = sources.filter((name) => {
		const text = readFileSync(new URL(name, src), 'utf8');
		return text.includes("'expo-file-system'") && text.split('\n').some((line) => /\.write\(/.test(line) && !/await|=>|return/.test(line));
	});
	expect(unawaited).toEqual([]);
});
