import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// react-native-tvos wraps every FlatList in a focus guide without a height: `flex: 1` inside it is 0, and hash lists, books
// and music showed no row on Android TV (2026-12-26). The renderer is native, so the source is what a unit test can hold.
it('gives a list its height through FillList, never flex: 1 on a FlatList', () => {
	const folder = new URL('./screens/', import.meta.url);
	const wrong = readdirSync(folder).filter((name) => name.endsWith('.tsx') && /<FlatList(?:<[^\n]*>)?\s[^>]*?style=\{\{ flex: 1 \}\}/.test(readFileSync(new URL(name, folder), 'utf8')));
	expect(wrong).toEqual([]);
});
