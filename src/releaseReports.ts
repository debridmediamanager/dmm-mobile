import type { ProviderTokens } from './model';
import type { SyncIdentity } from './sync';
import { searchToken } from './searchToken';
import { reporterIdFor } from './web/utils/reporterId';
import { dmmFetch } from './webStubs/dmmFetch';

export type ReportReason = 'porn' | 'wrong_imdb' | 'wrong_season' | 'malware';

function reporter(keys: ProviderTokens): string {
	const userId = reporterIdFor({ rdKey: keys.rd, adKey: keys.ad, torboxKey: keys.tb, premiumizeKey: keys.pm, offcloudKey: keys.oc, debridLinkKey: keys.dl });
	if (!userId) throw new Error('Sign in to a provider to report a release.');
	return userId;
}

/** Tells DMM a release is not what its page says. DMM counts reports per provider account, so it checks the login sent. */
export async function reportRelease(hash: string, imdbId: string, type: ReportReason, keys: ProviderTokens, post: typeof dmmFetch = dmmFetch): Promise<void> {
	const userId = reporter(keys);
	const [dmmProblemKey, solution] = await searchToken.get();
	const res = await post('/api/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hash, imdbId, userId, type, dmmProblemKey, solution }) });
	if (!res.ok) throw new Error(`DMM did not take the report (${res.status}).`);
}

/** DMM takes 100 reports a call and five calls in ten seconds. */
const MASS_BATCH = 100;
const MASS_SPACING_MS = 2500;

/** Reports every listed release for one reason. Says how many DMM took: a batch failing part-way does not undo those before it. */
export async function reportMany(hashes: readonly string[], imdbId: string, type: Exclude<ReportReason, 'malware'>, keys: ProviderTokens, post: typeof dmmFetch = dmmFetch, wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))): Promise<number> {
	const userId = reporter(keys);
	const [dmmProblemKey, solution] = await searchToken.get();
	let reported = 0;
	for (let at = 0; at < hashes.length; at += MASS_BATCH) {
		if (at) await wait(MASS_SPACING_MS);
		const reports = hashes.slice(at, at + MASS_BATCH).map((hash) => ({ hash, imdbId }));
		const res = await post('/api/report/mass', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reports, userId, type, dmmProblemKey, solution }) }).catch(() => null);
		const body = res?.ok ? ((await res.json().catch(() => null)) as { success?: boolean; reported?: number } | null) : null;
		if (!body?.success) {
			if (!reported) throw new Error(`DMM did not take the reports${res ? ` (${res.status})` : ''}.`);
			break;
		}
		reported += body.reported ?? 0;
	}
	return reported;
}

/** Who shares an uncached release right now, asked of its trackers by DMM. */
export async function seeders(hash: string, get: typeof dmmFetch = dmmFetch): Promise<{ seeders: number; leechers: number }> {
	const [key, solution] = await searchToken.get();
	const res = await get(`/api/torrents/stats?hash=${hash}&dmmProblemKey=${encodeURIComponent(key)}&solution=${encodeURIComponent(solution)}`);
	if (!res.ok) throw new Error(`DMM could not ask the trackers (${res.status}).`);
	const body = (await res.json()) as { seeders?: number; leechers?: number };
	return { seeders: body.seeders ?? 0, leechers: body.leechers ?? 0 };
}

/** DMM's stored track languages answer its pages, and the app only together with a provider login. */
export const withLogin = (identities: () => SyncIdentity[], post: typeof dmmFetch = dmmFetch) => (path: string, init?: RequestInit): Promise<Response> =>
	post(path, { ...init, body: JSON.stringify({ ...JSON.parse(String(init?.body ?? '{}')), identity: identities()[0] }) });
