import { openBook, unlessStopped, type OpenBook } from './bookProviders';
import { PROVIDER_META, type ProviderId } from './model';
import { ProviderApiError, RD_REFUSED } from './providerApi';
import type { BookRecord } from './webStubs/services/books/catalog';
import { DMM_ORIGIN } from './tvLink';
import { resolveBookSpan } from './web/services/books/bookSpan';
import { rangesAcross, type RangeReader } from './web/services/books/locate';
import { NotStored, type ByteRange } from './saveFiles';
import { LoginChanged } from './dmmCall';

/** DMM web's /books: the ebook and audiobook catalogues, and one book read from the user's own provider. */

export type BookProvider = 'tb' | 'pm' | 'ad' | 'rd';
export interface BookResult {
	md5: string | null;
	id: number;
	title: string;
	author: string;
	year: string;
	ext: string;
	language: string;
	size: number;
	collection: string;
	providers: BookProvider[];
}
export interface AudioBookResult {
	id: number;
	btih: string;
	title: string;
	authors: string;
	narrators: string;
	format: string;
	bitrate: string;
	language: string;
	published: string;
	size: number;
	fileCount: number;
	cached: BookProvider[];
	/** Whether the daily cache check has run for it yet. */
	checked: boolean;
	trackers: string[];
}
export interface BookCounts {
	total: number;
	cached: Partial<Record<BookProvider, number>>;
}
export type BookKind = 'ebook' | 'audio';

export interface Answer {
	status: number;
	headers: { get(name: string): string | null };
	json(): Promise<unknown>;
	body?: unknown;
}
export type Send = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<Answer>;
export const defaultSend = fetch as unknown as Send;

const COLLECTIONS: Record<string, string> = { libgen: 'LibGen', zlib: 'Z-Library', zlib3: 'Z-Library 3', ia: 'Internet Archive', scihub: 'Sci-Hub', upload: "Anna's Archive uploads", duxiu: 'DuXiu' };
export const collectionName = (id: string): string => COLLECTIONS[id] ?? id;

/** What there is to search, for anyone. */
export async function fetchBookCounts(send: Send = defaultSend): Promise<Record<BookKind, BookCounts>> {
	const response = await send(`${DMM_ORIGIN}/api/books/counts`);
	if (response.status !== 200) throw new Error(`Books could not be read (${response.status}).`);
	return (await response.json()) as Record<BookKind, BookCounts>;
}

const errorOf = async (response: Answer, fallback: string): Promise<{ message: string; accountRefused: boolean }> => {
	const body = (await response.json().catch(() => null)) as { error?: unknown; accountRefused?: unknown } | null;
	return { message: typeof body?.error === 'string' && body.error ? body.error : `${fallback} (${response.status}).`, accountRefused: body?.accountRefused === true };
};

export async function searchBooks<K extends BookKind>(kind: K, query: string, page: number, sponsorToken: string, send: Send = defaultSend): Promise<{ results: (K extends 'audio' ? AudioBookResult : BookResult)[]; hasMore: boolean }> {
	const response = await send(`${DMM_ORIGIN}/api/books/search?q=${encodeURIComponent(query)}&page=${page}${kind === 'audio' ? '&kind=audio' : ''}`, { headers: { 'x-dmm-sponsor': sponsorToken } });
	if (response.status !== 200) throw new Error((await errorOf(response, 'Search failed')).message);
	return (await response.json()) as never;
}

/** One place a book can be had: a copy of the file on one provider. */
export interface BookSource {
	copy: BookResult;
	provider: BookProvider;
	/** The provider's second copy is 2. */
	number: number;
}
export const sourceName = ({ provider, number }: Pick<BookSource, 'provider' | 'number'>): string => PROVIDER_META[provider].label + (number > 1 ? ` ${number}` : '');

/** Copies of one file as one book. Grouped after paging, so a copy on the next page joins its book. */
export function groupCopies(results: readonly BookResult[]): { book: BookResult; sources: BookSource[] }[] {
	const groups = new Map<string, BookResult[]>();
	for (const book of results) {
		const key = book.md5 ? `${book.md5}:${book.size}` : String(book.id);
		const copies = groups.get(key);
		if (copies) copies.push(book);
		else groups.set(key, [book]);
	}
	return [...groups.values()].map((copies) => {
		const counts = new Map<BookProvider, number>();
		return {
			book: copies[0],
			sources: copies.flatMap((copy) =>
				copy.providers.map((provider) => {
					const number = (counts.get(provider) ?? 0) + 1;
					counts.set(provider, number);
					return { copy, provider, number };
				})
			),
		};
	});
}

// Those that add a collection to the library for a moment come last.
const FALLBACK: BookProvider[] = ['tb', 'pm', 'ad', 'rd'];
/** The chosen source, the provider's other copies, then the other providers. */
export function sourceOrder(sources: readonly BookSource[], chosen: BookSource): BookSource[] {
	const rank = (source: BookSource) => (source === chosen ? -2 : source.provider === chosen.provider ? -1 : FALLBACK.indexOf(source.provider));
	return [...sources].sort((a, b) => rank(a) - rank(b));
}

/** DMM itself refused, so another source would be refused too. */
export class NoSourceHelps extends Error {}
export class AccountRefused extends Error {}
export class BookMismatch extends Error {
	constructor() {
		super('The download does not match this book. Nothing was saved. Try another copy.');
	}
}

export interface BookWriter {
	ranges(ranges: readonly ByteRange[]): Promise<void>;
	body(response: Answer): Promise<void>;
}

export interface BookDownload {
	sponsorToken: string;
	/** The provider's current login; asked for per source. */
	token(provider: ProviderId): Promise<string>;
	/** Whether the logins are still the ones signed in. */
	still?: () => boolean;
	/** Writes the ranges, or a whole response, end to end into a new cache file, and hands it over once it holds this book. */
	save(name: string, fill: (write: BookWriter) => Promise<void>, check: (size: number, md5: string) => void): Promise<void>;
	read: RangeReader;
	/** A collection added for this book may still be in the library. */
	warn(provider: BookProvider): void;
	onSource?(source: BookSource, previous: BookSource | null): void;
	signal?: AbortSignal;
	send?: Send;
	open?: typeof openBook;
}

const filenameOf = (disposition: string | null): string => {
	const star = disposition?.match(/filename\*=UTF-8''([^;]+)/);
	if (star) return decodeURIComponent(star[1]);
	return disposition?.match(/filename="([^"]+)"/)?.[1] ?? 'book';
};

/** The login's own fault, on every copy of that provider: a refused token or a plan without this. */
function refusedLogin(error: unknown): string | null {
	if (!(error instanceof ProviderApiError)) return null;
	const label = PROVIDER_META[error.provider].label;
	if (error.provider === 'rd' && error.status === 403) return RD_REFUSED;
	if (error.code === 'bad_token' || /^AUTH_/.test(error.code)) return `${label} refused your login. Log in again.`;
	return /PREMIUM|FREE_TRIAL/.test(error.code) ? `${label} does not allow this on your account. Check your plan there.` : null;
}

async function downloadFrom({ copy, provider }: BookSource, deps: BookDownload): Promise<string> {
	const send = deps.send ?? defaultSend;
	const local = provider === 'rd' || provider === 'ad';
	const token = await deps.token(provider);
	const ask = async (stream: boolean): Promise<Answer> => {
		const response = await send(`${DMM_ORIGIN}/api/books/download`, {
			method: 'POST',
			headers: { 'x-dmm-sponsor': deps.sponsorToken, 'content-type': 'application/json', ...(local ? {} : { authorization: `Bearer ${token}` }) },
			body: JSON.stringify({ id: copy.id, md5: copy.md5, provider, stream }),
		}).catch((error: unknown) => {
			throw error instanceof LoginChanged ? new NoSourceHelps(error.message) : stream ? error : new NoSourceHelps('DMM could not be reached.');
		});
		if (response.status === 200) return response;
		const { message, accountRefused } = await errorOf(response, 'Download failed');
		if (accountRefused) throw new AccountRefused(message);
		// Gone from the provider, or it failed. Anything else is DMM's own no.
		throw [410, 502, 504].includes(response.status) ? new Error(message) : new NoSourceHelps(message);
	};
	const check = (size: number, md5: string) => {
		if (size !== copy.size || md5.toLowerCase() !== copy.md5) throw new BookMismatch();
	};
	const answer = (await (await ask(false)).json()) as { kind?: string; ranges?: ByteRange[]; filename?: string; book?: BookRecord };
	unlessStopped(deps.signal);
	if (local) {
		const book = answer.book;
		if (answer.kind !== 'local' || !book || book.md5 !== copy.md5 || book.size !== copy.size) throw new NoSourceHelps('Search for this book again.');
		let opened: OpenBook;
		try {
			opened = await (deps.open ?? openBook)(provider, token, book, deps.read, () => deps.warn(provider), undefined, deps.signal, deps.still);
		} catch (error) {
			if (error instanceof LoginChanged) throw new NoSourceHelps(error.message);
			const refusal = refusedLogin(error);
			throw refusal ? new AccountRefused(refusal) : error;
		}
		try {
			if (!book.member && opened.span.length !== book.size) throw new BookMismatch();
			const { span, filename } = await resolveBookSpan(book as Parameters<typeof resolveBookSpan>[0], opened.span, deps.read);
			if (span.length !== book.size) throw new BookMismatch();
			await deps.save(filename, (write) => write.ranges(rangesAcross(span.parts, span.start, span.length)), check);
			return filename;
		} finally {
			await opened.release();
		}
	}
	if (answer.kind !== 'ranges' || !Array.isArray(answer.ranges)) throw new NoSourceHelps('Search for this book again.');
	const name = answer.filename ?? 'book';
	let unread = false;
	try {
		await deps.save(
			name,
			(write) =>
				write.ranges(answer.ranges!).catch((error: unknown) => {
					unread = !(error instanceof NotStored);
					throw error;
				}),
			check
		);
		return name;
	} catch (error) {
		// Only what could not be read goes through DMM: a file that is not this book stays refused.
		if (!unread || deps.signal?.aborted) throw error;
		const streamed = await ask(true);
		const filename = filenameOf(streamed.headers.get('content-disposition'));
		await deps.save(filename, (write) => write.body(streamed), check);
		return filename;
	}
}

/** What to tell the person at the end; null when they stopped it and nothing is left. A collection in `left` is named however it ended. */
export async function bookOutcome(download: Promise<{ name: string; refusals: string[] }>, left: readonly BookProvider[], signal: AbortSignal): Promise<[title: string, text: string] | null> {
	const say = (title: string, ...lines: string[]): [string, string] => [title, [...lines, ...[...new Set(left)].map((provider) => `Check your ${PROVIDER_META[provider].label} library: this book’s collection may still be there.`)].join('\n')];
	try {
		const { name, refusals } = await download;
		return say('Saved', name, ...refusals);
	} catch (error) {
		if (!signal.aborted) return say('Not saved', error instanceof Error ? error.message : String(error));
		return left.length ? say('Stopped') : null;
	}
}

/** Downloads from the chosen source, then from the book's others while they fail. The saved name, and any login that needs attention. */
export async function downloadBook(sources: readonly BookSource[], chosen: BookSource, has: (provider: BookProvider) => boolean, deps: BookDownload): Promise<{ name: string; refusals: string[] }> {
	let left = sourceOrder(sources, chosen).filter((source) => has(source.provider));
	const failures: string[] = [];
	const refusals: string[] = [];
	let previous: BookSource | null = null;
	while (left.length) {
		const [source] = left;
		left = left.slice(1);
		deps.onSource?.(source, previous);
		previous = source;
		try {
			return { name: await downloadFrom(source, deps), refusals };
		} catch (error) {
			if (error instanceof NoSourceHelps || error instanceof NotStored || deps.signal?.aborted) throw error;
			const message = error instanceof Error ? error.message : String(error);
			if (error instanceof AccountRefused) {
				refusals.push(message);
				left = left.filter((other) => other.provider !== source.provider);
			}
			const label = PROVIDER_META[source.provider].label;
			failures.push(message.includes(label) ? message : `${sourceName(source)}: ${message}`);
		}
	}
	throw new Error(failures.length > 1 ? ['No source worked.', ...new Set(failures)].join('\n') : (failures[0] ?? 'Log in to a provider that holds this book.'));
}
