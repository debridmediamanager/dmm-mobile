import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' }, Alert: { alert: vi.fn() } }));
vi.mock('expo-secure-store', () => ({}));
import { cachedAdd } from './cachedAdd';
import type { ProviderId } from './model';
import { addMagnet } from './providerApi';
import { LibrarySession } from './session';
import type { CredentialStorage } from './storage';

const hash = (digit: string) => digit.repeat(40);
type Magnet = { id: number; hash: string };

/** AllDebrid with an account behind each token, where nothing is ever cached. It answers a magnet it has with that one's id. */
function allDebrid(accounts: Record<string, Magnet[]>, before: (path: string, uploads: number) => unknown = () => undefined, listed: () => unknown = () => undefined) {
	const calls: { path: string; token: string }[] = [];
	const ids = new Map<string, number>();
	vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
		const path = url.split('/magnet/')[1] ?? url;
		const token = String((init.headers as Record<string, string>).Authorization ?? '').slice(7);
		const body = new URLSearchParams(String(init.body ?? ''));
		calls.push({ path, token });
		await before(path, calls.filter((call) => call.path === 'upload').length);
		const mine = accounts[token] ?? [];
		const ok = (data: unknown) => new Response(JSON.stringify({ status: 'success', data }));
		if (path === 'upload') {
			const wanted = /btih:([0-9a-f]{40})/.exec(body.get('magnets[]')!)![1];
			let row = mine.find((each) => each.hash === wanted);
			if (!row) {
				if (!ids.has(wanted)) ids.set(wanted, 100 + ids.size);
				mine.push((row = { id: ids.get(wanted)!, hash: wanted }));
			}
			return ok({ magnets: [{ id: row.id, hash: wanted, ready: false }] });
		}
		if (path === 'delete') return mine.splice(mine.findIndex((each) => String(each.id) === body.get('id')), 1), ok({ message: 'deleted' });
		if (path === 'status') {
			const answer = ok({ magnets: mine.map((row) => ({ ...row, filename: 'x', size: 1, status: 'Downloading', statusCode: 1, uploadDate: 1 })) });
			await listed();
			return answer;
		}
		return ok({ user: { username: token, isPremium: true, premiumUntil: 9e9 } });
	}));
	return calls;
}
const memory = (values: [ProviderId, string][] = []): CredentialStorage => {
	const kept = new Map<ProviderId, string>(values);
	return { get: async (provider) => kept.get(provider) ?? null, set: async (provider, value) => void kept.set(provider, value), remove: async (provider) => void kept.delete(provider) };
};
afterEach(() => vi.unstubAllGlobals());

describe('AllDebrid adds that take a miss out again', () => {
	it('go on with nobody else\'s account, whose own downloads they would delete', async () => {
		const accounts = { a: [] as Magnet[], b: [{ id: 104, hash: hash('5') }] };
		let session!: LibrarySession;
		let open!: () => void;
		const switched = new Promise<void>((resolve) => (open = resolve));
		const calls = allDebrid(accounts, (path, uploads) => {
			if (path !== 'upload') return;
			// All four that go at once are still out when the account changes.
			if (uploads === 4) void session.disconnect('ad').then(() => session.connect('ad', 'b')).then(open);
			return switched;
		});
		session = new LibrarySession(memory([['ad', 'a']]), undefined, null);
		await session.loadCredentials();
		const result = await session.addMany('ad', ['1', '2', '3', '4', '5', '6'].map((digit) => ({ kind: 'hash', hash: hash(digit) })), { cachedOnly: true });
		expect(accounts.b).toHaveLength(1);
		expect(calls.filter(({ path, token }) => token === 'b' && (path === 'upload' || path === 'delete'))).toEqual([]);
		expect(accounts.a).toEqual([]);
		expect(result.failed.at(-1)?.message).toContain('another account');
	});

	it('leave a download pressed while a check of the same release runs', async () => {
		const accounts = { a: [] as Magnet[] };
		let pressed: Promise<void> | null = null;
		// Between the check's look at the library and its upload.
		allDebrid(accounts, undefined, async () => {
			pressed ??= addMagnet('ad', 'a', hash('1'));
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		expect(await cachedAdd({ provider: 'ad', hash: hash('1') }, 'a', { keep: false }, async () => undefined)).toBe('uncached');
		await pressed;
		expect(accounts.a.map((row) => row.hash)).toEqual([hash('1')]);
	});

	it('leave a download pressed after a batch listed the library', async () => {
		const accounts = { a: [] as Magnet[] };
		let pressed: Promise<void> | null = null;
		allDebrid(accounts, async (path, uploads) => {
			if (path === 'upload' && uploads === 1) await (pressed ??= addMagnet('ad', 'a', hash('5')));
		});
		const session = new LibrarySession(memory([['ad', 'a']]), undefined, null);
		await session.loadCredentials();
		await session.addMany('ad', ['1', '2', '3', '4', '5'].map((digit) => ({ kind: 'hash', hash: hash(digit) })), { cachedOnly: true });
		expect(accounts.a.map((row) => row.hash)).toEqual([hash('5')]);
	});
});
