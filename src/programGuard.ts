import { Alert } from 'react-native';
import { runBulk, type BulkResult } from './core';
import { isDemoToken } from './demo';
import { PROVIDER_META, type ProviderId } from './model';
import { listedFiles, ProviderApiError, refusesFurtherAdds, tooManyRequests } from './providerApi';
import type { AddEntry } from './share';
import { findProgram, type ProgramFinding } from './web/utils/programFiles';

/**
 * The look inside a release before it goes to Premiumize or Offcloud (DMM web's utils/programGuard.ts). Their cache
 * checks name no files, so no row can have warned. The listing adds nothing; one that is late, failed or empty (an
 * uncached release has none) lets the add through. A refused login or a rate limit does not: nothing was looked into.
 */
export const LISTING_BUDGET_MS = 4_000;

/** Service and hash someone chose to add anyway: not asked again. */
const accepted = new Set<string>();

export const fakeMessage = (name: string) => `Not added. This is a program, not a video: ${name}`;
export const besideMessage = (name: string) => `It has a program next to the video: ${name}`;

/** What a listing said: a hash's files never change. */
const known = new Map<string, ProgramFinding | null>();

/** The program in a release, for the two services whose cache checks cannot say. `token` is null for the demo. */
export async function programIn(provider: ProviderId, token: string | null, hash: string): Promise<ProgramFinding | null> {
	const id = `${provider}:${hash.toLowerCase()}`;
	if ((provider !== 'pm' && provider !== 'oc') || !token || isDemoToken(token) || accepted.has(id)) return null;
	if (known.has(id)) return known.get(id)!;
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<[]>((resolve) => {
		timer = setTimeout(() => {
			resolve([]);
			controller.abort();
		}, LISTING_BUDGET_MS);
	});
	try {
		const files = await Promise.race([listedFiles(provider, token, hash, controller.signal), late]);
		const found = findProgram(files);
		if (files.length) known.set(id, found);
		return found;
	} catch (error) {
		if (refusedToSay(error)) throw error;
		return null;
	} finally {
		clearTimeout(timer);
	}
}

const refusedToSay = (error: unknown): error is ProviderApiError => error instanceof ProviderApiError && (tooManyRequests(error) || refusesFurtherAdds(error));
const unlooked = (error: ProviderApiError) => {
	const [why, then] = tooManyRequests(error) ? ['is limiting requests', 'Try again in a few minutes.'] : ['refused its login', 'Check it in Accounts.'];
	return new Error(`Not added. ${PROVIDER_META[error.provider].label} ${why}, so nobody could look for a program in it. ${then}`);
};

const askAnyway = (name: string) =>
	new Promise<boolean>((resolve) =>
		Alert.alert('Add it anyway?', `${besideMessage(name)}.`, [
			{ text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
			{ text: 'Add anyway', onPress: () => resolve(true) },
		], { cancelable: true, onDismiss: () => resolve(false) })
	);

/** Whether one add someone pressed may go ahead: throws for a program posing as the release, asks about one beside the video. */
export async function clearedToAdd(provider: ProviderId, token: string | null, hash: string, ask: (name: string) => Promise<boolean> = askAnyway): Promise<boolean> {
	const found = await programIn(provider, token, hash).catch((error) => {
		throw refusedToSay(error) ? unlooked(error) : error;
	});
	if (!found) return true;
	if (found.fake) throw new Error(fakeMessage(found.name));
	if (!(await ask(found.name))) return false;
	accepted.add(`${provider}:${hash.toLowerCase()}`);
	return true;
}

/** Several adds with nobody to ask for each: fakes are left out as failures, and the rest go in with a word on what they hold. Once the service refuses to say, nothing goes in. */
export async function addGuarded(
	provider: ProviderId,
	token: string | null,
	entries: readonly AddEntry[],
	add: (entries: readonly AddEntry[]) => Promise<BulkResult>
): Promise<BulkResult & { warnings: string[] }> {
	const beside = new Map<string, string>();
	let refusal: Error | null = null;
	const looked = provider === 'pm' || provider === 'oc' ? await runBulk(entries, async (entry) => {
		if (entry.kind === 'url') return;
		if (refusal) throw refusal;
		const found = await programIn(provider, token, entry.hash).catch((error) => {
			throw refusedToSay(error) ? (refusal = unlooked(error)) : error;
		});
		if (found?.fake) throw new Error(fakeMessage(found.name));
		if (found) beside.set(entry.hash, besideMessage(found.name));
	}, nameOf) : { done: 0, failed: [] };
	const refused = new Set(looked.failed.map(({ label }) => label));
	const clear = entries.filter((entry) => !refused.has(nameOf(entry)));
	// It would refuse the adds as well, and they would keep it from recovering.
	const why = (refusal as Error | null)?.message;
	if (why) return { done: 0, failed: [...looked.failed, ...clear.map((entry) => ({ label: nameOf(entry), message: why }))], warnings: [] };
	const result: BulkResult = clear.length ? await add(clear) : { done: 0, failed: [] };
	const failed = new Set(result.failed.map(({ label }) => label));
	return { ...result, failed: [...looked.failed, ...result.failed], warnings: [...beside].flatMap(([hash, message]) => (failed.has(hash) ? [] : [message])) };
}

const nameOf = (entry: AddEntry) => (entry.kind === 'url' ? entry.url : entry.hash);

/** Tests only. */
export const forgetPrograms = () => (accepted.clear(), known.clear());
