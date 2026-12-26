import { callDmm, type DmmFetch } from './dmmCall';

/** A copyright notice as DMM web's /copyright files it. DMM checks it and says what is wrong; a person reviews it. */
export const EMPTY_NOTICE = { claimantName: '', claimantEmail: '', representing: '', work: '', locations: '', releaseNames: '', reason: '', goodFaith: false, accurate: false };
export type Notice = typeof EMPTY_NOTICE;
export interface NoticeReceipt {
	id: string;
	hashes: number;
	releases: number;
	hashlists: number;
}

/** The longest DMM takes: it drops a longer rights holder without a word (src/pages/api/takedown/index.ts). */
export const MAX_LENGTH: Partial<Record<keyof Notice, number>> = { claimantName: 200, claimantEmail: 320, representing: 200, work: 10_000, reason: 10_000 };

/** Both statements are what makes a notice valid. */
export const canSend = (notice: Notice): boolean => notice.goodFaith && notice.accurate;

export async function sendNotice(notice: Notice, fetcher?: DmmFetch): Promise<NoticeReceipt> {
	const receipt = await callDmm('/api/takedown', { method: 'POST', json: notice }, fetcher);
	if (typeof receipt.id !== 'string' || !receipt.id) throw new Error("DMM's answer could not be read, so the notice may or may not have arrived.");
	return receipt;
}

const count = (value: number, one: string) => `${value} ${one}${value === 1 ? '' : one.endsWith('sh') ? 'es' : 's'}`;
export const receiptText = ({ hashes, releases, hashlists }: NoticeReceipt): string =>
	`We read ${count(hashes, 'hash')}, ${count(releases, 'release name')} and ${count(hashlists, 'share page')} from your notice. We will review it and reply to the email address you gave.`;
