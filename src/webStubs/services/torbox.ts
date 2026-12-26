import { cachedOnTorBox } from '../../releaseProviders';

export type TorBoxCachedItem = { name: string; size: number; hash: string; files?: { id?: number; name: string; size: number }[] };
export type TorBoxCachedResponse = Record<string, TorBoxCachedItem>;

export async function checkCachedStatus(params: { hash: string | string[]; format?: string; list_files?: boolean }, token = ''): Promise<{ success: boolean; data: TorBoxCachedResponse | null }> {
	return { success: true, data: (await cachedOnTorBox(token, [params.hash].flat())) as TorBoxCachedResponse };
}
