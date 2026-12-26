import { airTime, dayStart, type CalendarEpisode } from './calendar';
import { episodeCode } from './titles';
import { DMM_ORIGIN } from './tvLink';

/**
 * DMM web's /calendar: every show's episodes Trakt and TMDB list, not only yours (src/calendar.ts), from 7 days
 * back over 14 days. The rules (local days, search terms, the event a calendar gets) are web's src/pages/calendar.tsx.
 */
export interface ScheduledEpisode extends CalendarEpisode {
	network?: string;
	country?: string;
	premiere: boolean;
}

export const SCHEDULE_DAYS = 14;
const PAST_DAYS = 7;
const HOUR = 3600_000;

type Fetch = (url: string, init?: { headers: Record<string, string> }) => Promise<{ status: number; json(): Promise<unknown> }>;
const defaultFetch = fetch as unknown as Fetch;

/** The device's own date, not the UTC one. */
export const isoDate = (at: number): string => {
	const date = new Date(at);
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

/** /api/calendar's answer in air order; an episode without its show's IMDb id has no page and is left out. */
export function scheduleOf(body: any): ScheduledEpisode[] {
	const found = (Array.isArray(body?.days) ? body.days : [])
		.flatMap((day: any) => (Array.isArray(day?.items) ? day.items : []))
		.flatMap((item: any): ScheduledEpisode[] => {
			const when = airTime(item?.firstAired);
			const imdbId = item?.ids?.imdb;
			if (!when || typeof imdbId !== 'string' || !/^tt\d+$/.test(imdbId) || !Number.isInteger(item.season) || !Number.isInteger(item.episode)) return [];
			return [{ imdbId, show: String(item.title || imdbId), season: item.season, episode: item.episode, ...when, premiere: item.isPremiere === true, ...(item.network ? { network: String(item.network) } : {}), ...(item.country ? { country: String(item.country) } : {}) }];
		}) as ScheduledEpisode[];
	return found.sort((a, b) => a.airsAt - b.airsAt || a.show.localeCompare(b.show));
}

export async function fetchSchedule(now: number, fetcher: Fetch = defaultFetch): Promise<ScheduledEpisode[]> {
	const res = await fetcher(`${DMM_ORIGIN}/api/calendar?start=${isoDate(dayStart(now, -PAST_DAYS))}&days=${SCHEDULE_DAYS}`);
	if (res.status === 429) throw new Error('The schedule is asked for too often. Try again in a minute.');
	if (res.status !== 200) throw new Error(`The schedule could not be read (${res.status}).`);
	return scheduleOf(await res.json());
}

/** The shows on the sponsor's wanted list, as web's "My wanted shows". */
export async function fetchWantedShows(token: string, fetcher: Fetch = defaultFetch): Promise<Set<string>> {
	const res = await fetcher(`${DMM_ORIGIN}/api/wanted`, { headers: { 'x-dmm-sponsor': token } });
	const body = (await res.json().catch(() => null)) as { items?: { imdbId: string; kind: string }[]; error?: string } | null;
	if (res.status !== 200 || !Array.isArray(body?.items)) throw new Error(body?.error || `Your wanted list could not be read (${res.status}).`);
	return new Set(body.items.filter((item) => item.kind === 'show').map((item) => item.imdbId));
}

/** Every word must match the show, network, SxxEyy or IMDb id; a word may be a regular expression, and a broken one is read as text. */
export function scheduleFilter(query: string): (ep: ScheduledEpisode) => boolean {
	const terms = query.toLowerCase().split(/\s+/).filter(Boolean).map((term) => {
		try {
			const pattern = new RegExp(term, 'i');
			return (text: string) => pattern.test(text);
		} catch {
			return (text: string) => text.toLowerCase().includes(term);
		}
	});
	return (ep) => {
		const fields = [ep.show, ep.network ?? '', episodeCode(ep.season, ep.episode), ep.imdbId].filter(Boolean);
		return terms.every((matches) => fields.some(matches));
	};
}

const stamp = (at: number) => new Date(at).toISOString().replace(/[-:]|\.\d{3}/g, '');
const eventTitle = (ep: ScheduledEpisode) => `DMM: ${ep.show} (${episodeCode(ep.season, ep.episode)})`;
const showUrl = (ep: ScheduledEpisode) => `${DMM_ORIGIN}/show/${ep.imdbId}/${ep.season || 1}`;
const details = (ep: ScheduledEpisode) => [ep.network ? `Network: ${ep.network}` : '', `Link: ${showUrl(ep)}`].filter(Boolean).join('\n');

/** Google Calendar's new-event page, filled in. */
export function googleCalendarUrl(ep: ScheduledEpisode, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
	const query = { action: 'TEMPLATE', text: eventTitle(ep), dates: `${stamp(ep.airsAt)}/${stamp(ep.airsAt + HOUR)}`, ctz: timeZone || 'UTC', details: details(ep) };
	return `https://calendar.google.com/calendar/render?${Object.entries(query).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')}`;
}

const escapeIcs = (text: string) => text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');

/** The episodes as an iCalendar file, an hour each. */
export function icsOf(episodes: readonly ScheduledEpisode[], now: number): string {
	return [
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		'PRODID:-//Debrid Media Manager//Calendar//EN',
		...episodes.flatMap((ep) => [
			'BEGIN:VEVENT',
			// Two episodes of one show can air at once: web's id (show and time) would leave a calendar only the last.
			`UID:${ep.imdbId}-${stamp(ep.airsAt)}-${episodeCode(ep.season, ep.episode)}`,
			`DTSTAMP:${stamp(now)}`,
			`DTSTART:${stamp(ep.airsAt)}`,
			`DTEND:${stamp(ep.airsAt + HOUR)}`,
			`SUMMARY:${escapeIcs(eventTitle(ep))}`,
			`DESCRIPTION:${escapeIcs(details(ep))}`,
			`URL:${showUrl(ep)}`,
			'END:VEVENT',
		]),
		'END:VCALENDAR',
		'',
	].join('\r\n');
}
