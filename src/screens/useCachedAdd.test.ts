import { afterEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ cachedAdd: vi.fn(async () => 'added'), addMany: vi.fn(), programIn: vi.fn(), scope: vi.fn((): (() => boolean) => () => true) }));
vi.mock('react', () => ({ useCallback: (work: unknown) => work, useRef: (current: unknown) => ({ current }) }));
vi.mock('../AppContext', () => ({ useApp: () => ({ addMany: mocks.addMany, loginScope: mocks.scope, providerToken: async () => 'k', snapshot: { items: [] } }) }));
vi.mock('../availabilityReports', () => ({ reportCached: vi.fn(), reportUncached: vi.fn() }));
vi.mock('../cachedAdd', () => ({ cachedAdd: mocks.cachedAdd, outcomeOf: () => 'paused' }));
vi.mock('../programGuard', () => ({ programIn: mocks.programIn }));
vi.mock('../model', () => ({ PROVIDER_META: { pm: { label: 'Premiumize' } } }));
import { useCachedAdd } from './useCachedAdd';

afterEach(() => vi.clearAllMocks());

describe('an add in a run', () => {
	it('passes over a program posing as the release, so the run tries the next one', async () => {
		mocks.programIn.mockResolvedValue({ name: 'Film.1080p.exe', fake: true });
		expect(await useCachedAdd('tt1')('pm', 'a'.repeat(40))).toBe('uncached');
		expect(mocks.cachedAdd).not.toHaveBeenCalled();
	});
	it('waits when the service limits the look for a program, instead of adding unseen', async () => {
		mocks.programIn.mockRejectedValue(new Error('429'));
		expect(await useCachedAdd('tt1')('pm', 'a'.repeat(40))).toBe('paused');
		expect(mocks.cachedAdd).not.toHaveBeenCalled();
	});
	it('checks one release after another on a service, when two are pressed', async () => {
		mocks.programIn.mockResolvedValue(null);
		let finish!: (outcome: string) => void;
		mocks.cachedAdd.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
		const check = useCachedAdd('tt1');
		const both = Promise.all([check('rd', 'a'.repeat(40), false), check('rd', 'b'.repeat(40), false)]);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(mocks.cachedAdd).toHaveBeenCalledTimes(1);
		finish('added');
		await both;
		expect(mocks.cachedAdd).toHaveBeenCalledTimes(2);
	});
	it('adds nothing when the account is left during the look for a program', async () => {
		let signedIn = true;
		mocks.programIn.mockImplementation(async () => ((signedIn = false), null));
		const run = { signal: new AbortController().signal, still: () => signedIn };
		await expect(useCachedAdd('tt1')('pm', 'a'.repeat(40), true, run)).rejects.toThrow('changed');
		expect(mocks.cachedAdd).not.toHaveBeenCalled();
	});
	it('is for the account it was pressed under, also after waiting in line', async () => {
		let account = 'a';
		mocks.scope.mockImplementation(() => ((mine) => () => mine === account)(account));
		mocks.programIn.mockResolvedValue(null);
		let finish!: (outcome: string) => void;
		mocks.cachedAdd.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
		const check = useCachedAdd('tt1');
		const first = check('pm', 'a'.repeat(40));
		const second = check('pm', 'b'.repeat(40)).catch((error: Error) => error.message);
		await new Promise((resolve) => setTimeout(resolve, 5));
		account = 'b';
		finish('added');
		await first;
		expect(await second).toContain('changed');
		expect(mocks.cachedAdd).toHaveBeenCalledTimes(1);
		mocks.scope.mockImplementation(() => () => true);
	});
	it('stops a run whose account was left', async () => {
		mocks.programIn.mockResolvedValue(null);
		const run = { signal: new AbortController().signal, still: () => false };
		await expect(useCachedAdd('tt1')('pm', 'a'.repeat(40), true, run)).rejects.toThrow('changed');
		expect(mocks.cachedAdd).not.toHaveBeenCalled();
	});
	it('adds one with a program beside its video', async () => {
		mocks.programIn.mockResolvedValue({ name: 'readme.vbs', fake: false });
		expect(await useCachedAdd('tt1')('pm', 'a'.repeat(40))).toBe('added');
	});
});
