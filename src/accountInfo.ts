import { formatBytes } from './core';
import type { ProviderId } from './model';
import { readAccount } from './providerApi';
import { isPutioActive } from './web/services/putio';

/** A provider's own account answer as DMM web's service cards show it. Nothing here offers a renewal. */
export interface AccountInfo {
	facts: { label: string; value: string }[];
	/** Whole days of premium left, null where the account has none or the provider does not say. */
	daysLeft: number | null;
}

const DAY = 24 * 3600 * 1000;
const TORBOX_PLANS = ['Free', 'Essential', 'Pro', 'Standard'];
const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const day = (at: number): string => new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/** `until` in ms; an account that says it is not premium is Free whatever the date. */
function premium(active: boolean, until: number, now: number): { fact: AccountInfo['facts'][number]; daysLeft: number | null } {
	const known = Number.isFinite(until) && until > 0;
	if (!active) return { fact: { label: 'Premium', value: known && until <= now ? `Ended ${day(until)}` : 'None' }, daysLeft: null };
	if (!known) return { fact: { label: 'Premium', value: 'Active' }, daysLeft: null };
	const daysLeft = Math.max(0, Math.floor((until - now) / DAY));
	return { fact: { label: 'Premium', value: `Until ${day(until)} (${daysLeft === 1 ? '1 day' : `${daysLeft.toLocaleString()} days`} left)` }, daysLeft };
}

export function accountInfo(provider: ProviderId, user: Record<string, any>, now = Date.now()): AccountInfo {
	const show = (active: boolean, until: number, ...more: [label: string, value: string | false][]): AccountInfo => {
		const { fact, daysLeft } = premium(active, until, now);
		return { daysLeft, facts: [fact, ...more.flatMap(([label, value]) => (value === false ? [] : [{ label, value }]))] };
	};
	const count = (value: unknown) => typeof value === 'number' && value.toLocaleString();
	switch (provider) {
		case 'rd':
			// `premium` is the seconds left, `expiration` the date they end.
			return show(number(user.premium) > 0, number(user.premium) > 0 ? now + user.premium * 1000 : Date.parse(user.expiration), ['Points', count(user.points)]);
		case 'ad':
			return show(user.isPremium === true, number(user.premiumUntil) * 1000, ['Points', count(user.fidelityPoints)]);
		case 'tb': {
			const until = Date.parse(user.premium_expires_at);
			const cooldown = Date.parse(user.cooldown_until);
			const info = show(until > now, until, ['Downloads', typeof user.total_downloaded === 'number' && `${user.total_downloaded.toLocaleString()} torrents`], ['Cooldown until', cooldown > now && day(cooldown)]);
			return { ...info, facts: [{ label: 'Plan', value: TORBOX_PLANS[user.plan] ?? String(user.plan ?? 'Unknown') }, ...info.facts] };
		}
		case 'pm': {
			const until = number(user.premium_until) * 1000;
			// `limit_used` is the fraction used of a rolling pool of 1,000 points.
			const used = number(user.limit_used);
			return show(until > now, until, ['Fair use', `${(used * 1000).toFixed(1)} of 1000 points (${(used * 100).toFixed(2)}%)`], ['Cloud storage', `${bytes(user.space_used)} of 1 TB`], ['Booster points', count(user.booster_points)]);
		}
		case 'oc':
			// A bare date, read as this device's own day.
			return show(user.is_premium === true, Date.parse(`${user.expiration_date}T00:00:00`), ['Can download', typeof user.can_download === 'boolean' && (user.can_download ? 'Yes' : 'No')]);
		case 'dl':
			// `premiumLeft` is the seconds left, not a date.
			return show(user.accountType === 1, number(user.premiumLeft) > 0 ? now + user.premiumLeft * 1000 : 0, ['Points', count(user.pts)]);
		case 'pt':
			return {
				daysLeft: null,
				facts: [
					{ label: 'Plan', value: isPutioActive(user) ? 'Active' : 'No active plan' },
					{ label: 'Storage', value: `${bytes(user.disk?.used)} of ${bytes(user.disk?.size)} used, ${bytes(user.disk?.avail)} free` },
					{ label: 'Trash', value: `${bytes(user.trash_size)}, counted in the storage used until emptied` },
				],
			};
	}
}
const bytes = (value: unknown): string => (number(value) > 0 ? formatBytes(number(value)) : '0 B');

export const fetchAccountInfo = async (provider: ProviderId, token: string): Promise<AccountInfo> => accountInfo(provider, await readAccount(provider, token));

/** DMM web warns from a week before Real-Debrid's premium ends, once a day (its premiumCheck.ts). */
const WARN_DAYS = 7;

export interface WarningStore {
	read(): Promise<string | null>;
	write(text: string): Promise<void>;
}

/** The warning due now, if any; it counts as given. Without a token (none connected, or the demo's) nothing is asked. */
export async function expiryWarning(token: string | null, store: WarningStore, read: (token: string) => Promise<AccountInfo> = (key) => fetchAccountInfo('rd', key), now = Date.now()): Promise<{ title: string; message: string } | null> {
	if (!token) return null;
	const last = Number(await store.read().catch(() => null));
	if (last && now - last < DAY) return null;
	const { daysLeft } = await read(token);
	if (daysLeft === null || daysLeft > WARN_DAYS) return null;
	await store.write(String(now)).catch(() => undefined);
	return { title: 'Premium expiring soon', message: `Your Real-Debrid premium subscription will expire ${daysLeft === 0 ? 'today' : `in ${daysLeft === 1 ? '1 day' : `${daysLeft} days`}`}.` };
}
