import { afterEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ cachedAdd: vi.fn(async () => 'added'), addMany: vi.fn(), programIn: vi.fn() }));
vi.mock('react', () => ({ useCallback: (work: unknown) => work, useRef: (current: unknown) => ({ current }) }));
vi.mock('../AppContext', () => ({ useApp: () => ({ addMany: mocks.addMany, providerToken: async () => 'k', snapshot: { items: [] } }) }));
vi.mock('../availabilityReports', () => ({ reportCached: vi.fn(), reportUncached: vi.fn() }));
vi.mock('../cachedAdd', () => ({ cachedAdd: mocks.cachedAdd }));
vi.mock('../programGuard', () => ({ programIn: mocks.programIn }));
vi.mock('../model', () => ({ PROVIDER_META: {} }));
import { useCachedAdd } from './useCachedAdd';

afterEach(() => vi.clearAllMocks());

describe('an add in a run', () => {
	it('passes over a program posing as the release, so the run tries the next one', async () => {
		mocks.programIn.mockResolvedValue({ name: 'Film.1080p.exe', fake: true });
		expect(await useCachedAdd('tt1')('pm', 'a'.repeat(40))).toBe('uncached');
		expect(mocks.cachedAdd).not.toHaveBeenCalled();
	});
	it('adds one with a program beside its video', async () => {
		mocks.programIn.mockResolvedValue({ name: 'readme.vbs', fake: false });
		expect(await useCachedAdd('tt1')('pm', 'a'.repeat(40))).toBe('added');
	});
});
