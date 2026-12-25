import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ os: 'android', tv: false, saved: null as string | null }));
vi.mock('react-native', () => ({ Platform: { get OS() { return native.os; }, get isTV() { return native.tv; } }, Linking: { openURL: vi.fn(async () => undefined) } }));
vi.mock('expo-secure-store', () => ({ getItemAsync: vi.fn(async () => native.saved), setItemAsync: vi.fn(async () => undefined) }));
vi.mock('expo-intent-launcher', () => ({ startActivityAsync: vi.fn(async () => ({})) }));

import { Linking } from 'react-native';
import * as IntentLauncher from 'expo-intent-launcher';
import { chapterAt, chapterMarks, chapterName, chaptersOf, clock, endsAt, iosPlayerUrl, loadPlayer, openFileLink, playerClock, PLAYER_SCREEN, playersForPlatform, playsBuiltIn, ratioBox, retryFrom, sleepLabel, soundUnplayable, stallMessage } from './player';
import { _resetSettingsCache } from './settings';

const TB = 'https://store-024.weur.tb-cdn.st/zip/1?token=abc&x=1';

beforeEach(() => {
	native.os = 'android';
	native.tv = false;
	native.saved = null;
	_resetSettingsCache();
	vi.mocked(Linking.openURL).mockClear();
	vi.mocked(IntentLauncher.startActivityAsync).mockReset().mockResolvedValue({} as never);
});

describe('external players', () => {
	it('builds the iOS links DMM web builds, keeping a TorBox token inside one query value', () => {
		expect(iosPlayerUrl('ios/infuse', 'https://host/d/ABC/Sintel.mp4')).toBe('infuse://host/d/ABC/Sintel.mp4');
		expect(iosPlayerUrl('ios2/open-vidhub', TB)).toBe(`open-vidhub://x-callback-url/open?url=${encodeURIComponent(TB)}`);
		expect(iosPlayerUrl('ios3/senplayer', TB)).toBe(`senplayer://x-callback-url/play?url=${encodeURIComponent(TB)}`);
	});

	it('sends videos to the chosen Android app and everything else to the system', async () => {
		native.saved = 'android/org.videolan.vlc';
		await openFileLink(TB, 'Sintel.mkv');
		// A package alone is ignored by expo-intent-launcher: on the Pixel 6 it showed Android's picker (Photos, VLC).
		expect(IntentLauncher.startActivityAsync).toHaveBeenCalledWith('android.intent.action.VIEW', { data: TB, type: 'video/*', packageName: 'org.videolan.vlc', className: 'org.videolan.vlc.StartActivity' });
		await openFileLink(TB, 'Sintel.en.srt');
		expect(Linking.openURL).toHaveBeenCalledWith(TB);
	});

	it.each([
		['com.visionmpv.vision_mpv_mobile', 'VisionMPV'],
		['com.visionmpv.tv', 'VisionMPV (Android TV)'],
	])('opens VisionMPV by its own activity (%s)', async (packageName, label) => {
		native.saved = `android/${packageName}`;
		expect(playersForPlatform()).toContainEqual(expect.objectContaining({ id: native.saved, label }));
		await openFileLink(TB, 'Sintel.mkv');
		expect(IntentLauncher.startActivityAsync).toHaveBeenCalledWith('android.intent.action.VIEW', { data: TB, type: 'video/*', packageName, className: `${packageName}.MainActivity` });
	});

	it('asks Android for any video app when the chooser is set', async () => {
		native.saved = 'android/chooser';
		await openFileLink(TB, 'a.mp4');
		expect(IntentLauncher.startActivityAsync).toHaveBeenCalledWith('android.intent.action.VIEW', { data: TB, type: 'video/*' });
	});

	it('opens in another app the player asks for, whatever is chosen (the built-in player\'s fallback)', async () => {
		await openFileLink(TB, 'a.mkv', 'android/org.videolan.vlc');
		expect(IntentLauncher.startActivityAsync).toHaveBeenCalledWith('android.intent.action.VIEW', expect.objectContaining({ packageName: 'org.videolan.vlc' }));
	});

	it('says to pick another player when the chosen one is not installed', async () => {
		native.saved = 'android/com.brouken.player';
		vi.mocked(IntentLauncher.startActivityAsync).mockRejectedValue(new Error('No Activity found'));
		await expect(openFileLink(TB, 'a.mkv')).rejects.toThrow(/Just Player is not installed.*Choose another player in Settings/);
	});

	it('ignores a saved player from the other platform', async () => {
		native.saved = 'ios/infuse';
		expect(await loadPlayer()).toBe('builtin');
		expect(IntentLauncher.startActivityAsync).not.toHaveBeenCalled();
	});
});

describe('the built-in player', () => {
	it('leaves its screen only by the edge swipe, so dragging the seek bar to the right does not close it on iOS 26 and later', () => {
		// Seen on an iPhone 15 Pro (iOS 27): a drag along the seek bar popped the player (rightward) or cancelled the scrub (leftward).
		expect(PLAYER_SCREEN.fullScreenGestureEnabled).toBe(false);
		expect(PLAYER_SCREEN.gestureEnabled).not.toBe(false);
	});
	it('is the default where nothing is chosen, and plays only videos', async () => {
		expect(playersForPlatform()[0]).toEqual({ id: 'builtin', label: 'Built-in player' });
		expect(await loadPlayer()).toBe('builtin');
		expect(await playsBuiltIn('Sightings - 1x01 - The UFO Report.mp4')).toBe(true);
		expect(await playsBuiltIn('tears_of_steel.en.srt')).toBe(false);
	});

	it('gives way to a player chosen here or synced from DMM web, but not to one this platform lacks', async () => {
		native.saved = 'android/org.videolan.vlc';
		expect(await loadPlayer()).toBe('android/org.videolan.vlc');
		expect(await playsBuiltIn('a.mkv')).toBe(false);
		// DMM web's own default, synced from a desktop browser.
		native.saved = 'web/rd';
		_resetSettingsCache();
		expect(await loadPlayer()).toBe('builtin');
	});
});

describe('players on Apple TV', () => {
	it('offers no browser, which tvOS lacks, and starts on the built-in player', async () => {
		native.os = 'ios';
		native.tv = true;
		expect(playersForPlatform().map((player) => player.id)).not.toContain('browser');
		expect(await loadPlayer()).toBe('builtin');
		native.saved = 'browser';
		_resetSettingsCache();
		// A browser choice synced from an iPhone falls back to the built-in player here.
		expect(await loadPlayer()).toBe('builtin');
	});
});

describe('sound the built-in player cannot decode', () => {
	// libVLC's track lists as VideoLAN's MobileVLCKit 3.7.5 gave them (vlckit/check/sound.c in the simulator, 2026-11-12).
	const disable = { id: -1, name: 'Disable' };
	it('is told apart when every audio track is listed and none plays (a TrueHD-only episode without the decoder)', () => {
		expect(soundUnplayable({ audio: [disable, { id: 1, name: 'Track 1 - [English]' }, { id: 2, name: 'Track 2 - [Japanese]' }], audioIndex: -1 })).toBe(true);
	});
	it('is not when another track plays (TrueHD with AC3 beside it) or the video has no sound at all', () => {
		expect(soundUnplayable({ audio: [disable, { id: 0, name: 'TrueHD 5.1 - [English]' }, { id: 1, name: 'AC-3 5.1 - [English]' }], audioIndex: 1 })).toBe(false);
		expect(soundUnplayable({ audio: [disable, { id: 0, name: 'TrueHD 5.1 - [English]' }], audioIndex: 0 })).toBe(false);
		expect(soundUnplayable({ audio: [], audioIndex: -1 })).toBe(false);
		expect(soundUnplayable({ audio: [disable], audioIndex: -1 })).toBe(false);
	});
});

describe('player controls', () => {
	const NOW = Date.parse('2026-11-13T21:00:00Z');

	it('shows local time without a known duration, and separates it from an end time after midnight', () => {
		const now = new Date(2026, 10, 13, 23, 59, 50);
		const localTime = (date: Date) => date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
		for (const duration of [0, Infinity]) {
			expect(playerClock(now.getTime(), 0, duration, 1)).toEqual({ current: localTime(now), end: null, refreshIn: 10_000 });
		}
		// qa/clips/b.mp4 runs for 15 seconds. At normal speed it crosses midnight here.
		expect(playerClock(now.getTime(), 0, 15_000, 1)).toEqual({ current: localTime(now), end: localTime(new Date(2026, 10, 14, 0, 0)), refreshIn: 10_000 });
		expect(playerClock(now.getTime(), 0, 15_000, 2)).toEqual({ current: localTime(now), end: localTime(now), refreshIn: 2_500 });
	});

	it('ends at the time left, sooner when played faster', () => {
		// 50 s into a 24:53 episode
		expect(endsAt(NOW, 50_000, 1_493_000, 1) - NOW).toBe(1_443_000);
		expect(endsAt(NOW, 50_000, 1_493_000, 1.5) - NOW).toBe(962_000);
		expect(endsAt(NOW, 1_500_000, 1_493_000)).toBe(NOW);
	});

	it('shapes the picture to a ratio inside the screen', () => {
		// Pixel 6 in landscape
		expect(ratioBox(2400, 1080, '16:9')).toEqual({ left: 240, top: 0, width: 1920, height: 1080 });
		expect(ratioBox(2400, 1080, '4:3')).toEqual({ left: 480, top: 0, width: 1440, height: 1080 });
		// the same phone in portrait
		expect(ratioBox(1080, 2400, '16:9')).toEqual({ left: 0, top: 896, width: 1080, height: 608 });
	});

	it('names the sleep timer', () => {
		expect(sleepLabel(null, NOW)).toBe('Off');
		expect(sleepLabel('end', NOW, 'tv')).toBe('End of episode');
		expect(sleepLabel('end', NOW, 'movie')).toBe('End of film');
		expect(sleepLabel(NOW + 15 * 60_000, NOW)).toBe('15 min left');
		expect(sleepLabel(NOW + 14 * 60_000 + 1, NOW)).toBe('15 min left');
		expect(sleepLabel(NOW + 5_000, NOW)).toBe('1 min left');
	});
});

describe('chapters', () => {
	// libVLC's list for a remux: MakeMKV names, a nameless one, starts in ms.
	const chapters = [
		{ name: 'Chapter 01', time: 0 },
		{ name: 'Chapter 02', time: 312_480 },
		{ name: '', time: 845_052 },
		{ name: 'End Credits', time: 6_901_000 },
	];

	it('shows none for a file with one chapter or none', () => {
		expect(chaptersOf(null)).toEqual([]);
		expect(chaptersOf({ chapters: [] })).toEqual([]);
		expect(chaptersOf({ chapters: [{ name: 'Chapter 1', time: 0 }] })).toEqual([]);
		expect(chaptersOf({ chapters })).toBe(chapters);
	});

	it('finds the chapter playing from the time', () => {
		expect(chapterAt(chapters, 0)).toBe(0);
		expect(chapterAt(chapters, 312_479)).toBe(0);
		expect(chapterAt(chapters, 312_480)).toBe(1);
		expect(chapterAt(chapters, 1_000_000)).toBe(2);
		expect(chapterAt(chapters, 9_000_000)).toBe(3);
		// a first chapter after the start: nothing before it
		expect(chapterAt(chapters.slice(1), 100_000)).toBe(-1);
	});

	it('names a chapter, numbering one without a name', () => {
		expect(chapterName(chapters, 1)).toBe('Chapter 02');
		expect(chapterName(chapters, 2)).toBe('Chapter 03');
		expect(chapterName(chapters, 3)).toBe('End Credits');
		expect(chapterName([{ name: ' ', time: 0 }, ...chapters], 0)).toBe('Chapter 01');
	});

	it('marks chapter starts on the seek bar, not the file start nor past the end', () => {
		expect(chapterMarks(chapters, 7_000_000)).toEqual([312_480 / 7_000_000, 845_052 / 7_000_000, 6_901_000 / 7_000_000]);
		expect(chapterMarks(chapters, 6_901_000)).toEqual([312_480 / 6_901_000, 845_052 / 6_901_000]);
		// no duration yet (a stream without one)
		expect(chapterMarks(chapters, 0)).toEqual([]);
	});
});

describe('a stream that stops or never starts', () => {
	const T = 1_800_000_000_000;

	it('stops a stream whose clock has not moved for 30 s, and not before', () => {
		expect(stallMessage({ time: 436_000, movedAt: T, openedAt: T - 60_000 }, T + 29_000)).toBeNull();
		expect(stallMessage({ time: 436_000, movedAt: T, openedAt: T - 60_000 }, T + 30_000)).toBe('Playback stopped at 7:16: the stream stopped arriving.');
		expect(clock(3_723_000)).toBe('1:02:03');
	});

	it('gives up on a file whose clock never moves (Pixel 6, 2026-12-15)', () => {
		// Evangelion 1.0, TrueHD on AllDebrid: audio decode errors, then 0:00 and a spinner for 3.5 minutes with no Try again.
		expect(stallMessage({ time: 0, movedAt: 0, openedAt: T }, T + 30_000)).toBeNull();
		expect(stallMessage({ time: 0, movedAt: 0, openedAt: T }, T + 3.5 * 60_000)).toBe('It did not start playing in 90 seconds.');
		// Opening a file is slow on a Fire TV (a 26 s font scan): that is not giving up.
		expect(stallMessage({ time: 0, movedAt: 0, openedAt: T }, T + 89_000)).toBeNull();
	});

	it('retries a file that never started from where it was opened, not from the beginning', () => {
		// Opened at a 42-minute resume point and stuck: the clock still reads 0.
		expect(retryFrom({ time: 0, movedAt: 0, openedAt: T }, 2_520_000)).toBe(2_520_000);
		expect(retryFrom({ time: 436_000, movedAt: T, openedAt: T }, 2_520_000)).toBe(436_000);
		expect(retryFrom({ time: 0, movedAt: 0, openedAt: T }, null)).toBe(0);
	});
});
