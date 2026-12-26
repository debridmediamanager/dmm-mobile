import { DMM_ORIGIN } from './tvLink';

/** DMM's own routes, as its pages call them, for the screens that act on an account (transfers, requests, wanted). */
export type DmmFetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: any }) => Promise<{ status: number; json(): Promise<unknown> }>;
const defaultFetch = fetch as unknown as DmmFetch;

/** What DMM answered instead of doing it: its own words, which say why. */
export class DmmError extends Error {
	constructor(message: string, readonly status: number, readonly data: any = null) {
		super(message);
		this.name = 'DmmError';
	}
}

export async function callDmm(path: string, init: { method?: string; headers?: Record<string, string>; json?: unknown; body?: any } = {}, fetcher: DmmFetch = defaultFetch): Promise<any> {
	const { json, body, ...rest } = init;
	const res = await fetcher(`${DMM_ORIGIN}${path}`, {
		...rest,
		...(json === undefined ? { body } : { headers: { ...rest.headers, 'content-type': 'application/json' }, body: JSON.stringify(json) }),
	});
	const data = (await res.json().catch(() => null)) as any;
	if (res.status < 200 || res.status > 299) throw new DmmError(typeof data?.error === 'string' && data.error ? data.error : `DMM answered ${res.status}.`, res.status, data);
	return data ?? {};
}

/** The login a request was to carry is no longer the one signed in, or DMM is at another address. */
export class LoginChanged extends Error {
	constructor() {
		super('The accounts or the DMM server changed. Try again.');
	}
}
/** Right before a login is used, where something was waited for since it was read. */
export function sameLogin(still: (() => boolean) | undefined): void {
	if (still && !still()) throw new LoginChanged();
}
/**
 * A sender for what carries a login: `still` (LibrarySession.scope, taken before the login was read) is asked again
 * before every request, retries and later batches too, so that a login that was left goes nowhere, least to another server.
 */
export const whileSame = <Args extends unknown[], T>(still: (() => boolean) | undefined, send: (...args: Args) => Promise<T>) => (...args: Args): Promise<T> => (still && !still() ? Promise.reject(new LoginChanged()) : send(...args));

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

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
	} catch (error) {
		if (error instanceof LoginChanged) throw error;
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
