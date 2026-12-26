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

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
