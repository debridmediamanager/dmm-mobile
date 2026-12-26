import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AddRuns, pause } from './addRuns';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('lets one run of a service add at a time, and gives each its own stop', async () => {
	const runs = new AddRuns();
	const first = new AbortController();
	const running = runs.only('rd', first, () => pause(60_000, first.signal));
	expect(runs.busy('rd')).toBe(true);
	const elsewhere = vi.fn(async () => undefined);
	await runs.only('ad', new AbortController(), elsewhere);
	expect(elsewhere).toHaveBeenCalledTimes(1);
	const second = vi.fn(async () => undefined);
	await expect(runs.only('rd', new AbortController(), second)).rejects.toThrow('still adding');
	expect(second).not.toHaveBeenCalled();
	expect(runs.busy('rd')).toBe(true);
	expect(first.signal.aborted).toBe(false);
	first.abort();
	await running;
	expect(runs.busy('rd')).toBe(false);
});

it('keeps the spacing between the last add of a run and the first of the next', async () => {
	const runs = new AddRuns();
	const failing = runs.only('rd', new AbortController(), async () => Promise.reject(new Error('no')));
	await expect(failing).rejects.toThrow('no');
	const next = vi.fn(async () => undefined);
	const other = vi.fn(async () => undefined);
	await runs.only('ad', new AbortController(), other);
	expect(other).toHaveBeenCalledTimes(1);
	const waiting = runs.only('rd', new AbortController(), next);
	await vi.advanceTimersByTimeAsync(59_000);
	expect(next).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(1_000);
	await waiting;
	expect(next).toHaveBeenCalledTimes(1);
});
