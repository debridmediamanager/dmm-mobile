import { DMM_ORIGIN } from './tvLink';

/** One DMM call as the tools make it, and as their tests stand in for it. */
export type Http = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; json(): Promise<unknown> }>;
export const http = fetch as unknown as Http;

/** DMM turned a call down; `data` is its answer, for the callers that act on more than the text. */
export class DmmRefused extends Error {
	constructor(message: string, readonly status: number, readonly data: Record<string, unknown>) {
		super(message);
	}
}

interface Options {
	method?: 'GET' | 'POST' | 'DELETE';
	body?: unknown;
	bearer?: string;
	/** The sponsorship's token, for the higher limits; left out without one. */
	sponsor?: string | null;
}

/** Calls DMM and returns its JSON, or throws the reason DMM gave. `what` names the call when it gave none. */
export async function dmmCall<T>(path: string, what: string, { method = 'GET', body, bearer, sponsor }: Options = {}, fetcher: Http = http): Promise<T> {
	const headers: Record<string, string> = {};
	if (body !== undefined) headers['content-type'] = 'application/json';
	if (bearer) headers.authorization = `Bearer ${bearer}`;
	if (sponsor) headers['x-dmm-sponsor'] = sponsor;
	let res: Awaited<ReturnType<Http>>;
	try {
		res = await fetcher(`${DMM_ORIGIN}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
	} catch {
		throw new Error('Could not reach DMM. Check your connection and try again.');
	}
	const data = (await res.json().catch(() => null)) as T | null;
	const said = (data && typeof data === 'object' && !Array.isArray(data) ? data : {}) as Record<string, unknown>;
	const reason = [said.errorMessage, said.error].find((text): text is string => typeof text === 'string' && text !== '');
	if (res.status < 200 || res.status >= 300 || (said.status === 'error' && reason)) {
		throw new DmmRefused(reason ?? (res.status === 429 ? 'Too many requests. Try again in a minute.' : `${what} did not work (${res.status}).`), res.status, said);
	}
	if (data === null) throw new Error(`${what}: DMM's answer could not be read.`);
	return data;
}
