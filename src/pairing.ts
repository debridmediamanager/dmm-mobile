import type { CastService } from './cast';
import { castName } from './cast';
import { dmmCall, DmmRefused, http, type Http } from './dmmCall';
import { PROVIDERS, PROVIDER_META } from './model';
import { credentialsFromState, type BrowserState } from './sync';

/** Approving a code a TV or Kodi shows: DMM web's /tv and /kodi pages (its /api/tv/approve and /api/kodi/approve). */
export type PairKind = 'tv' | 'kodi';

/** Typed, pasted or a scanned link, shown as the screen shows it: ABCD-EFGH. */
export function formatCode(raw: string): string {
	const linked = /[?&]code=([a-z0-9-]+)/i.exec(raw)?.[1];
	const code = (linked ?? raw).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
	return code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}
export const isWholeCode = (code: string): boolean => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code);

/** What a TV linked with this state gets, by name. Settings always go along. */
export function sharedNames(state: BrowserState): string[] {
	const logins = credentialsFromState(state);
	return [
		...PROVIDERS.filter((provider) => logins[provider]).map((provider) => PROVIDER_META[provider].label),
		...(state['trakt:accessToken'] || state['trakt:refreshToken'] ? ['Trakt'] : []),
		...(state['en:account'] ? ['Easynews'] : []),
		...(state['dmm:apiKey'] ? ['DMM API key'] : []),
	];
}

/** put.io is DMM web's alone and never goes to a TV. */
const withoutPutio = (state: BrowserState): BrowserState => Object.fromEntries(Object.entries(state).filter(([key]) => !key.startsWith('pt:') && key !== 'dmm:accounts:pt'));

/** Linked, or on another internet connection than the TV's: `confirm` then has to be the person's own second press. */
export type PairAnswer = { linked: string[] } | { otherNetwork: string };

async function approve<T>(kind: PairKind, body: Record<string, unknown>, fetcher: Http): Promise<T | { otherNetwork: string }> {
	try {
		return await dmmCall<T>(`/api/${kind}/approve`, 'Linking', { method: 'POST', body }, fetcher);
	} catch (error) {
		if (error instanceof DmmRefused && error.data.otherNetwork === true) return { otherNetwork: error.message };
		throw error;
	}
}

export async function approveTv(code: string, state: BrowserState, confirm: boolean, fetcher: Http = http): Promise<PairAnswer> {
	const answer = await approve<{ services?: string[] }>('tv', { userCode: code, state: withoutPutio(state), confirmOtherNetwork: confirm }, fetcher);
	if ('otherNetwork' in answer) return answer;
	return { linked: (answer.services ?? []).map((service) => castName(service as CastService)) };
}

/** Kodi plays through DMM Cast, so it is given the accounts' cast tokens, not their logins. */
export async function approveKodi(code: string, casts: Partial<Record<CastService, string>>, apiKey: string | null, confirm: boolean, fetcher: Http = http): Promise<PairAnswer> {
	const answer = await approve<{ accounts?: { name: string }[]; sponsor?: boolean }>('kodi', { userCode: code, casts, ...(apiKey ? { apiKey } : {}), confirmOtherNetwork: confirm }, fetcher);
	if ('otherNetwork' in answer) return answer;
	return { linked: [...(answer.accounts ?? []).map(({ name }) => name), ...(answer.sponsor ? ['your sponsorship'] : [])] };
}
