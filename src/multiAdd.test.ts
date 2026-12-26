import { describe, expect, it, vi } from 'vitest';
import type { BulkResult } from './core';
import type { ProviderId } from './model';
import { addChoiceFor, addTargets, addToServices } from './multiAdd';
import type { AddEntry } from './share';

const hash = (digit: string): AddEntry => ({ kind: 'hash', hash: digit.repeat(40) });
const link: AddEntry = { kind: 'url', url: 'https://example.com/a.zip' };
const nameOf = (entry: AddEntry) => (entry.kind === 'url' ? entry.url : entry.hash);

describe('where an add goes', () => {
	// As dmm src/utils/magnetProviderPick.ts: "all" is a saved answer, and one sign-in leaves nothing to choose.
	it('keeps "All of them" while there are several services', () => {
		expect(addChoiceFor('all', ['rd', 'tb'])).toBe('all');
		expect(addChoiceFor('all', ['tb'])).toBe('tb');
		expect(addChoiceFor('all', [])).toBeNull();
		expect(addChoiceFor('tb', ['rd', 'tb'])).toBe('tb');
		expect(addTargets('all', ['rd', 'tb'])).toEqual(['rd', 'tb']);
		expect(addTargets('tb', ['rd', 'tb'])).toEqual(['tb']);
		expect(addTargets(null, [])).toEqual([]);
	});
});

describe('adding to several services', () => {
	const service = (fails: (provider: ProviderId, entry: AddEntry) => boolean) =>
		vi.fn(async (provider: ProviderId, entries: readonly AddEntry[], onProgress: (finished: number) => void): Promise<BulkResult> => {
			onProgress(entries.length);
			const failed = entries.filter((entry) => fails(provider, entry)).map((entry) => ({ label: nameOf(entry), message: 'full' }));
			return { done: entries.length - failed.length, failed };
		});

	it('sends web links to TorBox alone, counts across services and names the one that failed', async () => {
		const add = service((provider) => provider === 'rd');
		const seen: string[] = [];
		const result = await addToServices(['rd', 'tb'], [hash('a'), link], add, new Set(), (finished, total) => seen.push(`${finished}/${total}`));
		expect(add.mock.calls.map(([provider, entries]) => [provider, entries])).toEqual([['rd', [hash('a')]], ['tb', [hash('a'), link]]]);
		expect(result).toEqual({ done: 2, failed: [{ label: `Real-Debrid, ${'a'.repeat(40)}`, message: 'full' }] });
		expect(seen).toEqual(['1/3', '3/3']);
	});

	it('goes on to the next service when one cannot be asked at all, and says why', async () => {
		const done = new Set<string>();
		const add = vi.fn(async (provider: ProviderId, entries: readonly AddEntry[]): Promise<BulkResult> => {
			if (provider === 'ad') throw new Error('The login has expired.');
			return { done: entries.length, failed: [] };
		});
		const result = await addToServices(['ad', 'tb'], [hash('a'), hash('b')], add, done);
		expect(result).toEqual({ done: 2, failed: ['a', 'b'].map((digit) => ({ label: `AllDebrid, ${digit.repeat(40)}`, message: 'The login has expired.' })) });
		expect([...done].every((key) => key.startsWith('tb|'))).toBe(true);
	});

	it('tries only what failed when Add is pressed again', async () => {
		const done = new Set<string>();
		await addToServices(['rd', 'tb'], [hash('a'), hash('b')], service((provider, entry) => provider === 'tb' && nameOf(entry).startsWith('b')), done);
		const again = service(() => false);
		expect(await addToServices(['rd', 'tb'], [hash('a'), hash('b')], again, done)).toEqual({ done: 1, failed: [] });
		expect(again.mock.calls.map(([provider, entries]) => [provider, entries])).toEqual([['tb', [hash('b')]]]);
	});
});
