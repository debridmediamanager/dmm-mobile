import type { ProviderTokens } from './model';
import { searchToken } from './searchToken';
import { reporterIdFor } from './web/utils/reporterId';
import { dmmFetch } from './webStubs/dmmFetch';

export type ReportReason = 'porn' | 'wrong_imdb' | 'wrong_season' | 'malware';

/** Tells DMM a release is not what its page says. DMM counts reports per provider account, so it checks the login sent. */
export async function reportRelease(hash: string, imdbId: string, type: ReportReason, keys: ProviderTokens, post: typeof dmmFetch = dmmFetch): Promise<void> {
	const userId = reporterIdFor({ rdKey: keys.rd, adKey: keys.ad, torboxKey: keys.tb, premiumizeKey: keys.pm, offcloudKey: keys.oc, debridLinkKey: keys.dl });
	if (!userId) throw new Error('Sign in to a provider to report a release.');
	const [dmmProblemKey, solution] = await searchToken.get();
	const res = await post('/api/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hash, imdbId, userId, type, dmmProblemKey, solution }) });
	if (!res.ok) throw new Error(`DMM did not take the report (${res.status}).`);
}
