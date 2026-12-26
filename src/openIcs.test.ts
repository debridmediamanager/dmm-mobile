import { beforeEach, expect, it, vi } from 'vitest';
import { disk, resetDisk } from './test/fakeFiles';

const opened = vi.hoisted(() => [] as string[]);
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-file-system', () => import('./test/fakeFiles'));
vi.mock('expo-secure-store', () => ({}));
vi.mock('expo-intent-launcher', () => ({ startActivityAsync: async (_action: string, { data }: { data: string }) => void opened.push(data) }));

import { openIcs } from './openIcs';
import type { ScheduledEpisode } from './schedule';

const episode = (show: string) => ({ show, imdbId: 'tt1', season: 1, episode: 1, title: 'Pilot', airsAt: Date.UTC(2026, 11, 26, 20), premiere: false }) as ScheduledEpisode;
beforeEach(resetDisk);

it('keeps each export for the app that reads it, two of one name at once too', async () => {
	await Promise.all([openIcs([episode('Severance')], 'dmm-calendar'), openIcs([episode('Silo')], 'dmm-calendar')]);
	const texts = opened.map((uri) => disk.get(uri.replace('content://', '')));
	expect([texts[0]?.includes('Severance'), texts[1]?.includes('Silo')]).toEqual([true, true]);
	expect(opened.every((uri) => uri.endsWith('/dmm-calendar.ics'))).toBe(true);
});
