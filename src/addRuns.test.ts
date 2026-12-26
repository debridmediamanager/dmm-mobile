import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AddRuns, pause } from './addRuns';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('lets one run of a service add at a time, and gives each its own stop', async () => {
	const runs = new AddRuns();
	const first = new AbortController();
	const running = runs.only('rd', () => pause(60_000, first.signal));
	expect(runs.busy('rd')).toBe(true);
	const elsewhere = vi.fn(async () => undefined);
	await runs.only('ad', elsewhere);
	expect(elsewhere).toHaveBeenCalledTimes(1);
	const second = vi.fn(async () => undefined);
	await expect(runs.only('rd', second)).rejects.toThrow('still adding');
	expect(second).not.toHaveBeenCalled();
	expect(runs.busy('rd')).toBe(true);
	expect(first.signal.aborted).toBe(false);
	first.abort();
	await running;
	expect(runs.busy('rd')).toBe(false);
});

it('spaces the adds of runs, counting those pressed in between, which wait for nothing but the one under way', async () => {
	const runs = new AddRuns();
	const { signal } = new AbortController();
	const at: string[] = [];
	const start = Date.now();
	const add = (name: string) => async () => {
		at.push(`${name} ${(Date.now() - start) / 1000}`);
		await new Promise((resolve) => setTimeout(resolve, 5_000));
		return name;
	};
	const first = runs.paced('rd', signal, add('run'));
	await vi.advanceTimersByTimeAsync(1_000);
	const pressed = runs.single('rd', add('pressed'));
	const second = runs.paced('rd', signal, add('run'));
	const elsewhere = runs.paced('ad', signal, add('other'));
	await vi.advanceTimersByTimeAsync(100_000);
	expect(await Promise.all([first, pressed, second, elsewhere])).toEqual(['run', 'pressed', 'run', 'other']);
	expect(at).toEqual(['run 0', 'other 1', 'pressed 5', 'run 70']);
});

it('drops the add of a run stopped while it waited, and goes on after one that failed', async () => {
	const runs = new AddRuns();
	const own = new AbortController();
	await expect(runs.single('rd', async () => Promise.reject(new Error('no')))).rejects.toThrow('no');
	const add = vi.fn(async () => 'added');
	const waiting = runs.paced('rd', own.signal, add);
	own.abort();
	expect(await waiting).toBeNull();
	expect(add).not.toHaveBeenCalled();
	expect(await runs.single('rd', add)).toBe('added');
});
