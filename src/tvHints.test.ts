import { describe, expect, it } from 'vitest';
import { emptyLibraryHint, opensWebPages } from './tvHints';

describe('what a TV is told it can do', () => {
	it('names .torrent files only where they can be picked', () => {
		expect(emptyLibraryHint(true, false)).not.toContain('.torrent');
		expect(emptyLibraryHint(false, false)).toContain('Add magnets or .torrent files in Library.');
		expect(emptyLibraryHint(false, true)).toContain('or on DMM web');
	});

	it('has no web page buttons on Apple TV alone', () => {
		expect([opensWebPages('ios', true), opensWebPages('ios', false), opensWebPages('android', true)]).toEqual([false, true, true]);
	});
});
