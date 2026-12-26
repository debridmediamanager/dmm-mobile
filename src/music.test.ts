import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));

import { coverUri, fetchAlbum, fetchAlbums, fetchPopular, LoginRefused, MusicAccount, searchMusic, trackUrl, type AlbumPage, type MusicSend } from './music';
import { MusicPlayer } from './musicPlayer';
import type { MusicAlbum } from './webStubs/pages/api/music/library';
import { albumItems, rowItem, trackTitle } from './web/components/music/utils';
import { OFFICIAL_DMM_ORIGIN, setDmmOrigin } from './tvLink';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./test/fixtures/${name}-2026-12-26.json`, import.meta.url), 'utf8'));
const reply = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body });
const album: MusicAlbum = fixture('dmm-music-album').albums[0];
const items = () => albumItems(album);

afterEach(() => vi.unstubAllGlobals());

describe('the catalogue', () => {
	it('reads what DMM sent on 26 December 2026', async () => {
		const urls: string[] = [];
		const send = (name: string): MusicSend => async (url) => (urls.push(url), reply(fixture(name)));
		const page: AlbumPage = await fetchAlbums('recent', 'ep', 2, 48, send('dmm-music-library'));
		expect(page).toMatchObject({ totalAlbums: 5948, hasMore: true });
		expect((await fetchAlbum('a/b', send('dmm-music-album'))).tracks[0].title).toBe('Packt Like Sardines in a Crushd Tin Box');
		expect(trackTitle((await searchMusic('paranoid android', send('dmm-music-search'))).tracks[0].track)).toBe('Paranoid Android');
		expect(rowItem((await fetchPopular('m', send('dmm-music-popular')))[0])?.album.album).toBe('Pablo Honey');
		expect(urls.map((url) => url.split('/api/music/')[1])).toEqual(['library?summary=1&page=2&limit=48&sortBy=recent&type=ep', 'library?hash=a%2Fb', 'search?limit=20&q=paranoid%20android', 'popular?limit=10&artistMbid=m']);
		await expect(fetchAlbum('gone', async () => reply({ albums: [] }))).rejects.toThrow('Not in the catalogue');
	});
	it('finds DMM’s own covers', () => {
		expect(coverUri('/api/music/cover/x')).toBe('https://debridmediamanager.com/api/music/cover/x');
		expect(coverUri('https://a.example/x.jpg')).toBe('https://a.example/x.jpg');
		expect(coverUri(null)).toBeUndefined();
	});
});

describe('a track’s link', () => {
	const [track] = album.tracks;
	it('comes from Real-Debrid itself, without DMM', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => Response.json({ download: 'https://cdn.example/1.flac' })));
		const send = vi.fn();
		expect(await trackUrl(track, { token: 't' }, send)).toBe('https://cdn.example/1.flac');
		expect(send).not.toHaveBeenCalled();
	});
	it('is asked of DMM when the catalogue’s link is dead, with DMM’s reason on failure', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'hoster_unavailable', error_code: 19 }, { status: 503 })));
		const bodies: unknown[] = [];
		expect(await trackUrl(track, { token: 't' }, async (_url, init) => (bodies.push(JSON.parse(init!.body!)), reply({ streamUrl: 'https://cdn.example/2.flac' })))).toBe('https://cdn.example/2.flac');
		expect(bodies).toEqual([{ link: track.link, hash: track.hash, fileId: track.fileId, accessToken: 't' }]);
		await expect(trackUrl(track, { token: 't' }, async () => reply({ error: 'Real-Debrid no longer has this track.', dead: true }, 410))).rejects.toThrow('no longer has this track');
	});
	it('is not asked of DMM when Real-Debrid refuses the account or is limiting it', async () => {
		const send = vi.fn();
		vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'permission_denied', error_code: 9 }, { status: 403 })));
		const refused = trackUrl(track, { token: 't' }, send);
		await expect(refused).rejects.toBeInstanceOf(LoginRefused);
		await expect(refused).rejects.toThrow('premium');
		vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'too_many_requests', error_code: 34 }, { status: 429 })));
		await expect(trackUrl(track, { token: 't' }, send)).rejects.toThrow('limiting');
		expect(send).not.toHaveBeenCalled();
	});
	it('is not asked of DMM with a login left while Real-Debrid was asked', async () => {
		let same = true;
		vi.stubGlobal('fetch', vi.fn(async () => ((same = false), Response.json({ error: 'hoster_unavailable', error_code: 19 }, { status: 503 }))));
		const send = vi.fn(async () => reply({ streamUrl: 'https://cdn.example/2.flac' }));
		await expect(trackUrl(track, { token: 't', still: () => same }, send)).rejects.toThrow('server changed');
		expect(send).not.toHaveBeenCalled();
	});
	it('is not asked of DMM with a refused login', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'bad_token', error_code: 8 }, { status: 401 })));
		const send = vi.fn();
		await expect(trackUrl(track, { token: 't' }, send)).rejects.toThrow('Log in again');
		expect(send).not.toHaveBeenCalled();
	});
});

describe('the account', () => {
	const shelf = { albums: [], artists: [], playlists: [{ id: 'p', name: 'Mix', description: null, trackCount: 2, coverUrl: null, updatedAt: '' }] };
	const setup = (me: (path: string, method: string, token: string) => ReturnType<typeof reply>) => {
		let minted = 0;
		const calls: string[] = [];
		const account = new MusicAccount(async () => ({ token: 'rd', account: 'a' }), async (url, init) => {
			const path = url.split('/api/music/')[1];
			const method = init?.method ?? 'GET';
			calls.push(`${method} ${path}`);
			if (path === 'session') return reply({ token: `m${++minted}`, exp: Date.now() + 1e9 });
			const token = init!.headers!['x-dmm-music-token'];
			return path === 'me/library' ? reply(shelf) : path === 'me/likes?ids=1' ? reply({ ids: ['h-1'] }) : me(path, method, token);
		});
		return { account, calls };
	};
	it('signs in again at another DMM server, which never sees the first one’s session', async () => {
		const seen: string[] = [];
		const { account } = setup((_path, _method, token) => (seen.push(token), reply(null, 204)));
		await account.me('x');
		setDmmOrigin('https://dmm.example');
		await account.me('x').finally(() => setDmmOrigin(OFFICIAL_DMM_ORIGIN));
		expect(seen).toEqual(['m1', 'm2']);
	});
	it('is not signed in with a login left while the account was looked up', async () => {
		const send = vi.fn(async () => reply({ token: 'm1', exp: Date.now() + 1e9 }));
		let same = true;
		const account = new MusicAccount(async () => ((same = false), { token: 'rd', account: 'a', still: () => same }), send);
		await expect(account.me('x')).rejects.toThrow('changed');
		expect(send).not.toHaveBeenCalled();
	});
	it('signs in once for the library and the likes', async () => {
		const { account, calls } = setup(() => reply(null, 204));
		await Promise.all([account.open(), account.open()]);
		expect(calls).toEqual(['POST session', 'GET me/library', 'GET me/likes?ids=1']);
		expect([account.ready, account.liked.has('h-1'), account.shelf.playlists.length]).toEqual([true, true, 1]);
	});
	it('does not carry a like over to the account signed in while its session was refused', async () => {
		const sent: string[] = [];
		const account: MusicAccount = new MusicAccount(async () => ({ token: 'rd', account: 'a' }), async (url) => {
			sent.push(url.replace(/^.*\/api\/music\//, ''));
			if (url.endsWith('/session')) return Response.json({ token: `m${sent.length}`, exp: 9e15 });
			account.reset();
			return Response.json({ error: 'expired' }, { status: 401 });
		});
		await expect(account.me('likes', 'POST', { id: 1 })).rejects.toThrow('changed');
		expect(sent).toEqual(['session', 'me/likes']);
	});
	it('renews a refused session once', async () => {
		const { account, calls } = setup((_path, _method, token) => (token === 'm1' ? reply({ error: 'expired' }, 401) : reply({ items: [], total: 0, hasMore: false })));
		await account.likedPage(1);
		expect(calls.filter((call) => call === 'POST session')).toHaveLength(2);
		const never = setup(() => reply({ error: 'expired' }, 401));
		await expect(never.account.likedPage(1)).rejects.toThrow('expired');
		expect(never.calls).toHaveLength(4);
	});
	it('puts a refused like back', async () => {
		const { account } = setup(() => reply({ error: 'Failed to update likes' }, 500));
		await account.open();
		const done = account.like({ hash: 'h', fileId: 2, mbid: 'm' }, true);
		expect(account.liked.has('h-2')).toBe(true);
		await expect(done).rejects.toThrow('Failed to update likes');
		expect(account.liked.has('h-2')).toBe(false);
	});
	it('drops an answer for the account that was signed out', async () => {
		const { account } = setup(() => reply(null, 204));
		const opening = account.open();
		account.reset();
		await opening;
		expect([account.ready, account.shelf.playlists.length, account.error]).toEqual([false, 0, '']);
	});
});

describe('the player', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());
	const setup = (resolve: (id: string) => Promise<string> = async (id) => `https://cdn.example/${id}`, remote: unknown = null, stored: string | null = null) => {
		const saved: string[] = [];
		const put = vi.fn(async () => undefined);
		const played = vi.fn();
		const resolved = vi.fn(({ track }: { track: { id: string } }) => resolve(track.id));
		const player = new MusicPlayer({ resolve: resolved, played, store: { read: async () => stored, write: async (text) => void saved.push(text) }, remote: { get: async () => remote, put } });
		player.engine = { play: vi.fn(), pause: vi.fn(), seek: vi.fn() };
		return { player, saved, put, played, resolved };
	};
	const settle = () => vi.advanceTimersByTimeAsync(0);
	const title = (player: MusicPlayer) => player.now && trackTitle(player.now.track);

	it('plays an album through, asking for each link once and ahead of time', async () => {
		const { player, resolved } = setup();
		player.playContext(items(), 0, `album:${album.hash}`);
		await settle();
		player.onPlaying(player.source!.id);
		await settle();
		expect(resolved).toHaveBeenCalledTimes(2);
		const first = player.source!.id;
		player.onEnd(first);
		await settle();
		expect([title(player), resolved.mock.calls.length]).toEqual([trackTitle(album.tracks[1]), 2]);
		player.onEnd(first);
		expect(title(player)).toBe(trackTitle(album.tracks[1]));
	});
	it('repeats one track, and leaves it when skipped', async () => {
		const { player } = setup();
		player.playContext(items(), 0, 'x');
		player.cycleRepeat();
		player.cycleRepeat();
		await settle();
		const { id } = player.source!;
		player.onEnd(id);
		await settle();
		expect([player.source!.id === id, title(player)]).toEqual([false, trackTitle(album.tracks[0])]);
		player.next();
		expect(title(player)).toBe(trackTitle(album.tracks[1]));
	});
	it('goes back to the start after 3 seconds, else to the track before', async () => {
		const { player } = setup();
		player.playContext(items(), 1, 'x');
		await settle();
		player.onProgress(player.source!.id, 5, 200);
		player.previous();
		expect(player.engine!.seek).toHaveBeenCalledWith(0);
		player.previous();
		expect(title(player)).toBe(trackTitle(album.tracks[0]));
	});
	it('counts a play after 30 seconds heard, not after a jump', async () => {
		const { player, played } = setup();
		player.playContext(items(), 0, 'x');
		await settle();
		const { id } = player.source!;
		player.onProgress(id, 1, 200);
		player.seek(190);
		for (let at = 190.5; at < 200; at += 0.5) player.onProgress(id, at, 200);
		expect(played).not.toHaveBeenCalled();
		player.seek(0);
		for (let at = 0.5; at < 40; at += 0.5) player.onProgress(id, at, 200);
		expect(played).toHaveBeenCalledTimes(1);
	});
	it('asks for a new link once when one stops working, at the same place', async () => {
		const { player, resolved } = setup();
		player.playContext(items(), 0, 'x');
		await settle();
		player.onProgress(player.source!.id, 42, 200);
		player.onError(player.source!.id, 'Response code: 403');
		await settle();
		expect(player.source).toMatchObject({ startAt: 42 });
		expect([title(player), resolved.mock.calls.length]).toEqual([trackTitle(album.tracks[0]), 2]);
		player.onError(player.source!.id, 'Response code: 403');
		await settle();
		expect([title(player), player.error]).toEqual([trackTitle(album.tracks[1]), 'Response code: 403']);
	});
	it('stops after five tracks in a row that do not play', async () => {
		const many = Array.from({ length: 9 }, (_, n) => ({ track: { ...album.tracks[0], id: `t${n}` }, album }));
		const refused = setup(async () => Promise.reject(new Error('Real-Debrid refused your account.')));
		refused.player.playContext(many, 0, 'x');
		await settle();
		expect([refused.resolved.mock.calls.length, refused.player.isLoading, refused.player.error]).toEqual([5, false, 'Real-Debrid refused your account.']);
		const signedOut = setup(async () => Promise.reject(new LoginRefused('Log in again.')));
		signedOut.player.playContext(many, 0, 'x');
		await settle();
		expect([signedOut.resolved.mock.calls.length, signedOut.player.isLoading, signedOut.player.error]).toEqual([1, false, 'Log in again.']);
		// The links open, the files do not.
		const broken = setup();
		broken.player.playContext(many, 0, 'x');
		await settle();
		for (let n = 0; n < 30 && broken.player.source; n++) {
			broken.player.onError(broken.player.source.id, 'Unsupported');
			await settle();
		}
		expect([broken.player.now!.track.id, broken.player.source]).toEqual(['t4', null]);
	});
	it('follows a seek the system made while paused, and goes on from there', async () => {
		const { player, played } = setup();
		player.playContext(items(), 0, 'x');
		await settle();
		const { id } = player.source!;
		player.onPlaying(id);
		player.onPaused(id);
		player.onProgress(id, 120, 200);
		expect([player.position, player.isPlaying, played.mock.calls.length]).toEqual([120, false, 0]);
		player.onError(id, 'Response code: 403');
		await settle();
		expect(player.source).toMatchObject({ startAt: 120 });
	});
	it('gives way to a film and goes on from the same place', async () => {
		const { player } = setup();
		player.playContext(items(), 0, 'x');
		await settle();
		player.onProgress(player.source!.id, 42, 200);
		player.suspend();
		expect([player.source, player.position]).toEqual([null, 42]);
		player.toggle();
		await settle();
		expect(player.source).toMatchObject({ startAt: 42 });
	});
	it('saves the queue without links and restores it paused; the account’s only when this device has none', async () => {
		const { player, saved, put } = setup();
		player.playContext(items(), 1, 'album:x');
		await settle();
		player.toggleShuffle();
		player.toggleShuffle();
		await vi.advanceTimersByTimeAsync(5000);
		expect(put).toHaveBeenCalledTimes(1);
		const text = saved.at(-1)!;
		expect(text).not.toContain('cdn.example');
		expect(JSON.parse(text)).toMatchObject({ version: 2, volume: 1 });
		const here = setup(undefined, null, text);
		await here.player.restore();
		expect([title(here.player), here.player.source]).toEqual([trackTitle(album.tracks[1]), null]);
		const other = setup(undefined, JSON.parse(text));
		await other.player.restore();
		expect(title(other.player)).toBe(trackTitle(album.tracks[1]));
		// Older saves could hold file names as titles: the queue goes, the settings stay.
		const old = setup(undefined, null, JSON.stringify({ ...JSON.parse(text), version: 1, repeatMode: 'all' }));
		await old.player.restore();
		expect([old.player.now, old.player.repeatMode]).toEqual([null, 'all']);
	});
	it('does not restore over what was just started, nor after signing out', async () => {
		const { player: source, saved } = setup();
		source.playContext(items(), 2, 'x');
		const busy = setup(undefined, null, saved.at(-1)!);
		const restoring = busy.player.restore();
		busy.player.playContext(items(), 0, 'x');
		await restoring;
		expect(title(busy.player)).toBe(trackTitle(album.tracks[0]));
		const out = setup(undefined, JSON.parse(saved.at(-1)!));
		const late = out.player.restore();
		out.player.reset();
		await late;
		expect(out.player.now).toBeNull();
	});
});
