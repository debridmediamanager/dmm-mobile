import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('./playback', () => ({ documentStore: vi.fn() }));
import { EMPTY_QUERY, filterAndSortLibrary, mediaTypeOf, searchName, setTypesByHand, titleKeyOf } from './core';
import type { LibraryItem } from './model';
import { TypeOverrides } from './typeOverrides';

const row = (id: string, filename: string, hash = id.repeat(40).slice(0, 40)): LibraryItem => ({ id: `rd:${id}`, provider: 'rd', title: filename, filename, hash, size: 1, progress: 100, status: 'finished', serviceStatus: '', added: '2026-01-01T00:00:00.000Z', files: [] });

afterEach(() => setTypesByHand(new Map()));

describe('types set by hand', () => {
	it('wins over the name, regroups the title, survives a restart and goes back', async () => {
		let saved: string | null = null;
		const store = { read: async () => saved, write: async (text: string) => void (saved = text) };
		const overrides = new TypeOverrides(store);
		const show = row('a', 'Some.Show.S01E02.1080p.mkv');
		expect(mediaTypeOf(show)).toBe('tv');
		const key = titleKeyOf(show);
		const heard = vi.fn();
		overrides.subscribe(heard);
		await overrides.set(show, 'movie');
		expect(heard).toHaveBeenCalled();
		expect(mediaTypeOf(show)).toBe('movie');
		expect(titleKeyOf(show)).not.toBe(key);
		setTypesByHand(new Map());
		await new TypeOverrides(store).load();
		// A re-added release has another id and the same hash.
		expect(mediaTypeOf({ ...show, id: 'rd:new' })).toBe('movie');
		await overrides.set(show, null);
		expect(mediaTypeOf(show)).toBe('tv');
		expect(titleKeyOf(show)).toBe(key);
	});
	it('reads an unreadable file as nothing set', async () => {
		await new TypeOverrides({ read: async () => '{', write: async () => undefined }).load();
		expect(mediaTypeOf(row('a', 'Film.2020.mkv'))).toBe('movie');
	});
});

describe('unique titles and searching again', () => {
	it('shows only titles held once', () => {
		const items = [row('a', 'Film.One.2020.1080p.mkv'), row('b', 'Film.One.2020.2160p.mkv'), row('c', 'Film.Two.2021.mkv')];
		expect(filterAndSortLibrary(items, { ...EMPTY_QUERY, view: 'uniquetitle' }).map((item) => item.id)).toEqual(['rd:c']);
	});
	it('searches by title, not by release name', () => {
		expect(searchName('Film.One.2020.1080p.WEB.mkv')).toBe('Film One');
		expect(searchName('[Group] Some Show - 05 [1080p].mkv')).toBe('Some Show');
		expect(searchName('Some.Show.S01E02.mkv')).toBe('Some Show');
	});
});
