import { dmmFetch } from '../dmmFetch';

/** DMM web retries seven times; a phone's screen gives up sooner, and what asks through this is a nicety. */
export async function fetchWithRetry(path: string, init?: RequestInit): Promise<Response> {
	for (let attempt = 0; ; attempt++) {
		const response = await dmmFetch(path, init);
		if (attempt === 2 || (response.status !== 429 && response.status < 500)) return response;
		const seconds = Number(response.headers.get('retry-after')) || 2 ** attempt;
		await new Promise((resolve) => setTimeout(resolve, Math.min(seconds, 30) * 1000));
	}
}
