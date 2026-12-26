import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({ sizes: {} as Record<string, number>, copied: [] as string[] }));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-file-system', () => {
	class File {
		size = 0;
		constructor(_folder: unknown, readonly name: string) {}
		copy = async () => void disk.copied.push(this.name);
		static downloadFileAsync = async (url: string, file: File) => void (file.size = disk.sizes[url] ?? 0);
	}
	return { File, Directory: class { create() {} delete() {} }, FileMode: {}, Paths: {} };
});

import type { Directory } from 'expo-file-system';
import { saveTracks, trackFileName } from './musicFiles';
import type { MusicAlbum } from './webStubs/pages/api/music/library';

const album: MusicAlbum = JSON.parse(readFileSync(new URL('./test/fixtures/dmm-music-album-2026-12-26.json', import.meta.url), 'utf8')).albums[0];
const folder = {} as Directory;
beforeEach(() => {
	disk.sizes = Object.fromEntries(album.tracks.map((track) => [track.id, track.bytes]));
	disk.copied = [];
});

it('names the disc when there are several, so no track replaces another', () => {
	expect(trackFileName(album.tracks[3], album.tracks)).toBe('2-01. The Amazing Sounds Of Orgy.flac');
	expect(trackFileName(album.tracks[0], album.tracks.slice(0, 3))).toBe('01. Packt Like Sardines In A Crushd Tin Box.flac');
	expect(new Set(album.tracks.map((track) => trackFileName(track, album.tracks))).size).toBe(album.tracks.length);
});
it('goes on past a track that failed or came short, and saves neither', async () => {
	disk.sizes[album.tracks[1].id] = 5;
	const link = async (track: { id: string }) => (track.id === album.tracks[2].id ? Promise.reject(new Error('gone')) : track.id);
	const { saved, failed } = await saveTracks(album, album.tracks, folder, link, () => undefined, new AbortController().signal);
	expect([saved, failed.map(({ message }) => message), disk.copied.length]).toEqual([4, ['The file is not complete.', 'gone'], 4]);
});
it('stops between tracks', async () => {
	const stop = new AbortController();
	const { saved, failed } = await saveTracks(album, album.tracks, folder, async (track) => track.id, (index) => index === 2 && stop.abort(), stop.signal);
	expect([failed.length, saved <= 3]).toEqual([0, true]);
});
