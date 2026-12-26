import { addProviderFor, type BulkResult } from './core';
import { PROVIDER_META, type ProviderId } from './model';
import type { AddEntry } from './share';

/** DMM web's `settings:addMagnetProvider`: one service, or every connected one. */
export type AddChoice = ProviderId | 'all';

export const addChoiceFor = (wanted: string | null | undefined, connected: readonly ProviderId[]): AddChoice | null =>
	wanted === 'all' && connected.length > 1 ? 'all' : addProviderFor(wanted, connected);

export const addTargets = (choice: AddChoice | null, connected: readonly ProviderId[]): ProviderId[] => (choice === 'all' ? [...connected] : choice ? [choice] : []);

const nameOf = (entry: AddEntry) => (entry.kind === 'url' ? entry.url : entry.hash);

/**
 * Adds to one service after another; one that cannot be asked fails for itself alone. Web links go to TorBox alone. `done` remembers what went in while the dialog is
 * open, so pressing Add again after a failure tries only what failed: Real-Debrid would hold the rest twice.
 */
export async function addToServices(
	targets: readonly ProviderId[],
	entries: readonly AddEntry[],
	add: (provider: ProviderId, entries: readonly AddEntry[], onProgress: (finished: number) => void) => Promise<BulkResult>,
	done: Set<string>,
	onProgress: (finished: number, total: number) => void = () => undefined
): Promise<BulkResult> {
	const jobs = targets.map((provider) => ({ provider, todo: entries.filter((entry) => (entry.kind !== 'url' || provider === 'tb') && !done.has(`${provider}|${nameOf(entry)}`)) }));
	const total = jobs.reduce((sum, { todo }) => sum + todo.length, 0);
	const all: BulkResult = { done: 0, failed: [] };
	let before = 0;
	for (const { provider, todo } of jobs) {
		if (!todo.length) continue;
		const start = before;
		const result = await add(provider, todo, (finished) => onProgress(start + finished, total)).catch((error: unknown): BulkResult => ({ done: 0, failed: todo.map((entry) => ({ label: nameOf(entry), message: error instanceof Error ? error.message : String(error) })) }));
		before += todo.length;
		const failed = new Set(result.failed.map(({ label }) => label));
		for (const entry of todo) if (!failed.has(nameOf(entry))) done.add(`${provider}|${nameOf(entry)}`);
		all.done += result.done;
		all.failed.push(...result.failed.map((failure) => (targets.length > 1 ? { ...failure, label: `${PROVIDER_META[provider].label}, ${failure.label}` } : failure)));
	}
	return all;
}
