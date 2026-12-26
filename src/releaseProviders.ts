import { cacheRequest } from './providerApi';

/** The providers' own cache checks, asked from this device with the user's login as DMM web's pages do. None of them adds anything. */
const CHUNK = 1000;
const chunks = (hashes: string[]): string[][] => {
	const clean = hashes.map((hash) => hash.trim().toLowerCase()).filter(Boolean);
	return Array.from({ length: Math.ceil(clean.length / CHUNK) }, (_, n) => clean.slice(n * CHUNK, (n + 1) * CHUNK));
};

export async function cachedOnTorBox(token: string, hashes: string[]): Promise<Record<string, unknown>> {
	const body = await cacheRequest('tb', token, hashes);
	return (body.data as Record<string, unknown> | null) ?? {};
}

export interface PremiumizeHit {
	hash: string;
	cached: boolean;
	filename: string | null;
	filesize: number | null;
}

export async function cachedOnPremiumize(token: string, hashes: string[]): Promise<PremiumizeHit[]> {
	const found: PremiumizeHit[] = [];
	for (const chunk of chunks(hashes)) {
		const body = await cacheRequest('pm', token, chunk);
		const answers = Array.isArray(body.response) ? body.response : [];
		// Answers line up with the hashes by position only: a short list would mark the wrong releases.
		if (answers.length !== chunk.length) throw new Error(`Premiumize answered ${answers.length} of ${chunk.length} releases.`);
		const names = Array.isArray(body.filename) ? body.filename : [];
		const sizes = Array.isArray(body.filesize) ? body.filesize : [];
		chunk.forEach((hash, n) => {
			const cached = answers[n] === true;
			found.push({ hash, cached, filename: typeof names[n] === 'string' ? names[n] : null, filesize: cached ? Number(sizes[n]) || null : null });
		});
	}
	return found;
}

/** Offcloud names its hits alone. */
export async function cachedOnOffcloud(token: string, hashes: string[]): Promise<{ hash: string; cached: boolean }[]> {
	const found: { hash: string; cached: boolean }[] = [];
	for (const chunk of chunks(hashes)) {
		const body = await cacheRequest('oc', token, chunk);
		const hits = new Set((Array.isArray(body.cachedItems) ? body.cachedItems : []).map((hash) => String(hash).toLowerCase()));
		found.push(...chunk.map((hash) => ({ hash, cached: hits.has(hash) })));
	}
	return found;
}
