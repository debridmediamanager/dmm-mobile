import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' }, Alert: { alert: vi.fn() } }));
vi.mock('expo-secure-store', () => ({}));
import { Alert } from 'react-native';
import { DEMO_KEY } from './demo';
import { listedFiles } from './providerApi';
import { addGuarded, clearedToAdd, forgetPrograms, LISTING_BUDGET_MS, programIn } from './programGuard';
import type { AddEntry } from './share';
import directdl from './test/fixtures/pm-directdl-dune-2026-12-21.json';
import listings from './test/fixtures/dmm-program-listings-torbox-2026-12-25.json';

const [fakeHash, fake] = Object.entries(listings.fakes).find(([, files]) => files.some(({ path }) => path.endsWith('.mkv')))!;
const [mixedHash, mixed] = Object.entries(listings.real).find(([, files]) => files.some(({ path }) => path.endsWith('.vbs')))!;
type Files = typeof fake;
const asPm = (files: Files) => ({ status: 'success', content: files.map(({ path, bytes }) => ({ path, size: bytes, link: 'https://cdn.example/x' })) });
/** Offcloud sends a file's folder as a list of path segments. */
const asOc = (files: Files) => [{ cached: true, files: files.map(({ path, bytes }) => ({ folder: path.split('/').slice(0, -1), filename: path.split('/').pop(), size: bytes })) }];
const serve = (answer: (url: string, init: RequestInit) => unknown) => {
	const mock = vi.fn(async (url: string, init: RequestInit) => new Response(JSON.stringify(await answer(url, init))));
	vi.stubGlobal('fetch', mock);
	return mock;
};

beforeEach(forgetPrograms);
afterEach(() => (vi.unstubAllGlobals(), vi.useRealTimers()));

describe('a listing', () => {
	it('reads Premiumize\'s recorded answer, every file with its size', async () => {
		serve(() => directdl.body);
		const files = await listedFiles('pm', 'k', fakeHash);
		expect(files).toEqual(directdl.body.content.map(({ path, size }) => ({ path, bytes: size })));
		expect(files.length).toBeGreaterThan(1);
		expect(await clearedToAdd('pm', 'k', fakeHash)).toBe(true);
	});
});

describe('a single add', () => {
	it('refuses a fake on Premiumize every time, asked by magnet and without adding it', async () => {
		const mock = serve(() => asPm(fake));
		const ask = vi.fn();
		await expect(clearedToAdd('pm', 'k', fakeHash, ask)).rejects.toThrow(/^Not added\. .*\.exe$/);
		await expect(clearedToAdd('pm', 'k', fakeHash, ask)).rejects.toThrow('Not added.');
		expect(ask).not.toHaveBeenCalled();
		expect(mock.mock.calls.map(([url]) => url)).toEqual(['https://www.premiumize.me/api/transfer/directdl']);
		expect(new URLSearchParams(String(mock.mock.calls[0][1].body)).get('src')).toBe(`magnet:?xt=urn:btih:${fakeHash}`);
	});
	it('refuses a fake on Offcloud', async () => {
		const mock = serve(() => asOc(fake));
		await expect(clearedToAdd('oc', 'k', fakeHash)).rejects.toThrow('Not added.');
		expect(mock.mock.calls[0][0]).toBe('https://offcloud.com/api/cache/info');
		expect(JSON.parse(String(mock.mock.calls[0][1].body))).toEqual({ urls: [`magnet:?xt=urn:btih:${fakeHash}`], includeFiles: true });
	});
	it('asks about a program beside a video, once it is accepted no more, and per service', async () => {
		serve((url) => (url.includes('offcloud') ? asOc(mixed) : asPm(mixed)));
		const ask = vi.fn(async (_name: string) => false);
		expect(await clearedToAdd('pm', 'k', mixedHash, ask)).toBe(false);
		ask.mockResolvedValue(true);
		expect(await clearedToAdd('pm', 'k', mixedHash, ask)).toBe(true);
		expect(ask).toHaveBeenLastCalledWith('Importante Leeme!.vbs');
		expect(await clearedToAdd('pm', 'k', mixedHash.toUpperCase(), ask)).toBe(true);
		expect(ask).toHaveBeenCalledTimes(2);
		await clearedToAdd('oc', 'k', mixedHash, ask);
		expect(ask).toHaveBeenCalledTimes(3);
	});
	it('takes Cancel for a no', async () => {
		serve(() => asPm(mixed));
		vi.mocked(Alert.alert).mockImplementationOnce((_title, _message, buttons) => buttons![0].onPress!());
		expect(await clearedToAdd('pm', 'k', mixedHash)).toBe(false);
	});
	it('lets it through when the listing fails, is empty, was not resolved or is late', async () => {
		serve(() => ({ status: 'error', message: 'not cached' }));
		expect(await clearedToAdd('pm', 'k', fakeHash)).toBe(true);
		serve(() => [{ cached: false }]);
		expect(await clearedToAdd('oc', 'k', fakeHash)).toBe(true);
		serve(() => ({ status: 'success', content: [{ path: 'a.exe', size: 1, link: 'magnet:?xt=x' }] }));
		expect(await clearedToAdd('pm', 'k', fakeHash)).toBe(true);
		vi.useFakeTimers();
		serve(() => new Promise(() => undefined));
		const late = clearedToAdd('pm', 'k', fakeHash);
		await vi.advanceTimersByTimeAsync(LISTING_BUDGET_MS);
		expect(await late).toBe(true);
	});
	it('asks nothing for the demo login, without a login or of the other services', async () => {
		const mock = serve(() => asPm(fake));
		expect(await programIn('pm', DEMO_KEY, fakeHash)).toBeNull();
		expect(await programIn('oc', null, fakeHash)).toBeNull();
		for (const provider of ['rd', 'ad', 'tb', 'dl', 'pt'] as const) expect(await programIn(provider, 'k', fakeHash)).toBeNull();
		expect(mock).not.toHaveBeenCalled();
	});
});

describe('a service that will not say', () => {
	const refuse = (status: number) => {
		const mock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ status: 'error', message: 'no' }), { status }));
		vi.stubGlobal('fetch', mock);
		return mock;
	};
	it.each([401, 403, 429])('stops the look at a %i, and adds nothing it did not look into', async (status) => {
		const mock = refuse(status);
		const add = vi.fn(async (todo: readonly AddEntry[]) => ({ done: todo.length, failed: [] }));
		const many = Array.from({ length: 100 }, (_, n): AddEntry => ({ kind: 'hash', hash: String(n).padStart(40, '0') }));
		const result = await addGuarded('pm', 'k', many, add);
		// The four that were on their way.
		expect(mock.mock.calls.length).toBeLessThanOrEqual(4);
		expect(add).not.toHaveBeenCalled();
		expect(result.done).toBe(0);
		expect(result.failed).toHaveLength(100);
		expect(result.failed[99].message).toMatch(/^Not added\. Premiumize/);
	});
	it.each(['authentication_failed', 'rate_limit_reached'])('knows Premiumize\'s %s, which comes as an HTTP 200', async (code) => {
		const mock = serve(() => ({ status: 'error', message: 'no', code }));
		const add = vi.fn(async (todo: readonly AddEntry[]) => ({ done: todo.length, failed: [] }));
		const result = await addGuarded('pm', 'k', Array.from({ length: 20 }, (_, n): AddEntry => ({ kind: 'hash', hash: String(n).padStart(40, '0') })), add);
		expect([mock.mock.calls.length <= 4, add.mock.calls.length, result.failed.length]).toEqual([true, 0, 20]);
	});
	it('adds none of those it did look into either, once one was refused', async () => {
		vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => (String(init.body).includes('c'.repeat(40)) ? new Response('{}', { status: 429 }) : new Response(JSON.stringify({ status: 'success', content: [] })))));
		const add = vi.fn(async (todo: readonly AddEntry[]) => ({ done: todo.length, failed: [] }));
		const result = await addGuarded('pm', 'k', ['a', 'b', 'c', 'd'].map((digit): AddEntry => ({ kind: 'hash', hash: digit.repeat(40) })), add);
		expect(add).not.toHaveBeenCalled();
		expect([result.done, result.failed.map(({ label }) => label[0]).sort()]).toEqual([0, ['a', 'b', 'c', 'd']]);
	});
	it('does not add a single one either, and says so', async () => {
		refuse(429);
		await expect(clearedToAdd('pm', 'k', fakeHash)).rejects.toThrow(/^Not added\. Premiumize/);
	});
});

describe('several adds', () => {
	const entries: AddEntry[] = [{ kind: 'hash', hash: fakeHash }, { kind: 'hash', hash: mixedHash }, { kind: 'hash', hash: 'c'.repeat(40) }];
	const answer = (_url: string, init: RequestInit) => {
		const body = String(init.body);
		return body.includes(fakeHash) ? asPm(fake) : body.includes(mixedHash) ? asPm(mixed) : { status: 'error' };
	};
	it('leaves a fake out, and adds the rest with a word on what one holds', async () => {
		serve(answer);
		const add = vi.fn(async (todo: readonly AddEntry[]) => ({ done: todo.length, failed: [] }));
		const result = await addGuarded('pm', 'k', entries, add);
		expect(add.mock.calls[0][0]).toEqual(entries.slice(1));
		expect(result.done).toBe(2);
		expect(result.failed).toEqual([{ label: fakeHash, message: expect.stringMatching(/^Not added\./) }]);
		expect(result.warnings).toEqual(['It has a program next to the video: Importante Leeme!.vbs']);
	});
	it('adds nothing when every one is a fake, and only passes on for other services', async () => {
		const mock = serve(answer);
		const add = vi.fn(async (todo: readonly AddEntry[]) => ({ done: todo.length, failed: [] }));
		expect((await addGuarded('pm', 'k', entries.slice(0, 1), add)).done).toBe(0);
		expect(add).not.toHaveBeenCalled();
		mock.mockClear();
		expect((await addGuarded('tb', 'k', entries, add)).done).toBe(3);
		expect(mock).not.toHaveBeenCalled();
	});
});
