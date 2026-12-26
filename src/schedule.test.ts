import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({ getItemAsync: vi.fn(async () => null), setItemAsync: vi.fn(), deleteItemAsync: vi.fn() }));
vi.mock('expo-file-system', () => ({ File: class {}, Paths: {} }));

import { fetchSchedule, fetchWantedShows, googleCalendarUrl, icsOf, isoDate, scheduleFilter, scheduleOf } from './schedule';
import { byDay } from './calendar';
import captured from './test/fixtures/dmm-calendar-2026-12-26.json';

const schedule = scheduleOf(captured.body);
const find = (show: string, episode: number) => schedule.find((ep) => ep.show === show && ep.episode === episode)!;
const shows = (query: string) => [...new Set(schedule.filter(scheduleFilter(query)).map((ep) => ep.show))];

describe("every show's schedule (/api/calendar)", () => {
	it('reads the captured answer in air order, grouped by the local day, premieres kept', () => {
		expect(schedule).toHaveLength(captured.body.days.reduce((sum, day) => sum + day.items.length, 0));
		expect(schedule.map((ep) => ep.airsAt)).toEqual(schedule.map((ep) => ep.airsAt).sort((a, b) => a - b));
		expect(find('Harry Potter', 1)).toMatchObject({ imdbId: 'tt13918446', season: 1, premiere: true, network: 'HBO', timed: true });
		for (const { day, episodes } of byDay(schedule)) for (const ep of episodes) expect(isoDate(ep.airsAt)).toBe(isoDate(day));
	});

	it('leaves out what has no IMDb id or air time', () => {
		const item = captured.body.days[0].items[0];
		expect(scheduleOf({ days: [{ items: [{ ...item, ids: { trakt: 1 } }, { ...item, firstAired: null }, item] }] })).toHaveLength(1);
		expect(scheduleOf(null)).toEqual([]);
	});

	it('asks for 14 days from the local date a week ago, and says when it cannot be read', async () => {
		const urls: string[] = [];
		const now = new Date(2026, 11, 26, 0, 30).getTime();
		await fetchSchedule(now, async (url) => (urls.push(url), { status: 200, json: async () => captured.body }));
		expect(urls[0]).toMatch(/\/api\/calendar\?start=2026-12-19&days=14$/);
		await expect(fetchSchedule(now, async () => ({ status: 500, json: async () => ({}) }))).rejects.toThrow('could not be read (500)');
	});

	it('searches show, network, episode and IMDb id, all words, as patterns, a broken pattern as text', () => {
		expect(shows('harry')).toEqual(['Harry Potter']);
		expect(shows('hbo s01e01')).toEqual(['Harry Potter']);
		expect(shows('tt9340526')).toEqual(['P-Valley']);
		expect(shows('^the')).toEqual(['The Demon Hunter', 'The Promised Land', 'The Day']);
		expect(shows('(')).toEqual([]);
		expect(shows('')).toHaveLength(new Set(schedule.map((ep) => ep.show)).size);
	});

	it('reads the wanted shows, films left out, with the sponsor token; a refusal says why', async () => {
		let sent: unknown;
		const wanted = await fetchWantedShows('TOKEN', async (_url, init) => {
			sent = init?.headers;
			return { status: 200, json: async () => ({ items: [{ imdbId: 'tt13918446', kind: 'show' }, { imdbId: 'tt0133093', kind: 'movie' }] }) };
		});
		expect(sent).toEqual({ 'x-dmm-sponsor': 'TOKEN' });
		expect([...wanted]).toEqual(['tt13918446']);
		await expect(fetchWantedShows('TOKEN', async () => ({ status: 429, json: async () => ({ error: 'Rate limit exceeded' }) }))).rejects.toThrow('Rate limit exceeded');
	});
});

describe('adding an episode to a calendar', () => {
	it("fills in Google Calendar's new event: an hour, the network and the DMM page", () => {
		const url = new URL(googleCalendarUrl(find('Harry Potter', 1), 'Europe/Berlin'));
		expect(Object.fromEntries(url.searchParams)).toEqual({
			action: 'TEMPLATE',
			text: 'DMM: Harry Potter (S01E01)',
			dates: '20261225T050000Z/20261225T060000Z',
			ctz: 'Europe/Berlin',
			details: 'Network: HBO\nLink: https://debridmediamanager.com/show/tt13918446/1',
		});
	});

	it('writes an .ics with one event each: escaped, CRLF lines, an id per episode, specials linked to season 1', () => {
		const special = { ...find('Very Important People', 45), show: 'A, B; C\\D' };
		const text = icsOf([special, { ...special, episode: 46 }], Date.parse('2026-12-26T10:00:00Z'));
		const lines = text.split('\r\n');
		expect(text).not.toMatch(/[^\r]\n/);
		expect(lines[0]).toBe('BEGIN:VCALENDAR');
		expect(lines.at(-2)).toBe('END:VCALENDAR');
		expect(lines).toContain('SUMMARY:DMM: A\\, B\\; C\\\\D (S00E45)');
		expect(lines).toContain('DTSTART:20261226T000000Z');
		expect(lines).toContain('URL:https://debridmediamanager.com/show/tt30468994/1');
		expect(new Set(lines.filter((line) => line.startsWith('UID:'))).size).toBe(2);
	});
});
