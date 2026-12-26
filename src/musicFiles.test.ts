import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({ sizes: {} as Record<string, number>, copied: [] as string[], full: false }));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-file-system', () => {
	class File {
		size = 0;
		constructor(_folder: unknown, readonly name: string) {}
		copy = async () => {
			if (disk.full) throw new Error('No space left on device');
			disk.copied.push(this.name);
		};
		static downloadFileAsync = async (url: string, file: File) => void (file.size = disk.sizes[url] ?? 0);
	}
	return { File, Directory: class { create() {} delete() {} }, FileMode: {}, Paths: {} };
});

import type { Directory } from 'expo-file-system';
import { renewCredential } from './auth';
import { trackUrl } from './music';
import { oneAccount, saveTracks, trackFileName } from './musicFiles';
import type { MusicAlbum } from './webStubs/pages/api/music/library';

const album: MusicAlbum = JSON.parse(readFileSync(new URL('./test/fixtures/dmm-music-album-2026-12-26.json', import.meta.url), 'utf8')).albums[0];
const folder = {} as Directory;
beforeEach(() => {
	disk.sizes = Object.fromEntries(album.tracks.map((track) => [track.id, track.bytes]));
	disk.copied = [];
	disk.full = false;
});

afterEach(() => vi.unstubAllGlobals());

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
it.each([401, 403, 429])('asks for no further track once Real-Debrid answers the account with %i', async (status) => {
	const asked = vi.fn(async (_url: string) => Response.json({ error: 'no' }, { status }));
	vi.stubGlobal('fetch', asked);
	const tracks = album.tracks.map((track) => ({ ...track, link: 'https://real-debrid.com/d/ABCDEFGHIJKLM' }));
	const { saved, failed } = await saveTracks(album, tracks, folder, (track) => trackUrl(track, { token: 't' }), () => undefined, new AbortController().signal);
	expect([saved, failed.length, asked.mock.calls.length]).toEqual([0, 1, 1]);
});
it.each([
	['a refused renewal ends it', async () => new Response('{}', { status: 401 }), 1],
	['a dropped connection does not', async () => Promise.reject(new TypeError('Network request failed')), album.tracks.length],
])('a login that is due: %s', async (_name, answer, asked) => {
	const renewal = vi.fn(answer);
	vi.stubGlobal('fetch', renewal);
	const link = async () => (await renewCredential('rd', { token: 'old', refresh: 'code', clientId: 'c', clientSecret: 's', expiresAt: 1 })).token;
	const { saved, failed } = await saveTracks(album, album.tracks, folder, link, () => undefined, new AbortController().signal);
	expect([saved, failed.length, renewal.mock.calls.length]).toEqual([0, asked, asked]);
});
it('stops when this device cannot store a track', async () => {
	disk.full = true;
	const link = vi.fn(async (track: { id: string }) => track.id);
	const { failed } = await saveTracks(album, album.tracks, folder, link, () => undefined, new AbortController().signal);
	expect([failed.length, link.mock.calls.length]).toEqual([1, 1]);
});
it('never goes on with another account, but does with a renewed token', async () => {
	const logins = [{ account: 'a', token: '1' }, { account: 'a', token: '2' }, { account: 'b', token: '3' }];
	const token = oneAccount(async () => logins.shift()!);
	const used: string[] = [];
	const { saved, failed } = await saveTracks(album, album.tracks, folder, async (track) => (used.push((await token()).token), track.id), () => undefined, new AbortController().signal);
	expect([saved, used, failed.length]).toEqual([2, ['1', '2'], 1]);
});
