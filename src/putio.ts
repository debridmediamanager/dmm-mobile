import type { LibraryFile, LibraryItem } from './model';
import { ProviderApiError } from './providerError';
import * as putio from './web/services/putio';
import { getPutioStatusText, getPutioUserTorrentStatus, parsePutioDate, parsePutioRowId, toPutioRowId } from './web/utils/putioRow';
import { displayName } from './validation';

/** put.io as a library provider: DMM web's own client (src/web/services/putio.ts) in the app's rows and errors. */
export async function putioCall<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		if (!(error instanceof putio.PutioError)) throw error;
		throw new ProviderApiError('pt', error.message, putio.isPutioAuthError(error) ? 'bad_token' : error.code, error.status || undefined);
	}
}

const transferId = (itemId: string): number => {
	const id = parsePutioRowId(itemId);
	if (!id) throw new ProviderApiError('pt', 'That is not a put.io item.', 'invalid_id');
	return id;
};

export function putioItem(transfer: putio.PutioTransfer, files?: LibraryFile[]): LibraryItem {
	const hash = putio.putioTransferHash(transfer);
	// A fresh add is named after the magnet it was given (recorded 2026-11-15) until put.io has read it.
	const filename = transfer.name && !/^magnet:/i.test(transfer.name) ? transfer.name : hash || 'Unnamed transfer';
	const [status, progress] = getPutioUserTorrentStatus(transfer.status, transfer.percent_done);
	return {
		id: toPutioRowId(transfer.id),
		provider: 'pt',
		title: displayName(filename),
		filename,
		hash,
		size: transfer.size ?? 0,
		progress,
		status,
		serviceStatus: getPutioStatusText(transfer.status),
		added: (parsePutioDate(transfer.created_at) ?? new Date(0)).toISOString(),
		files: files ?? [],
		filesLoaded: files !== undefined,
		kind: 'transfer',
		seeders: transfer.peers_sending_to_us ?? undefined,
		speed: transfer.down_speed ?? undefined,
	};
}

export const listPutio = (token: string): Promise<LibraryItem[]> =>
	putioCall(async () => (await putio.listPutioTransfers(token)).filter((transfer) => transfer.id > 0).map((transfer) => putioItem(transfer)));

export const detailPutio = (token: string, itemId: string): Promise<LibraryItem> =>
	putioCall(async () => {
		const transfer = await putio.getPutioTransfer(token, transferId(itemId));
		if (!transfer.file_id || transfer.file_id <= 0) return putioItem(transfer, []);
		try {
			const { files } = await putio.listPutioTransferFiles(token, transfer.file_id);
			return putioItem(transfer, files.map((file) => ({ id: String(file.id), name: file.name, path: file.path, size: file.size ?? 0 })));
		} catch (error) {
			// Its files were deleted on put.io, which leaves the transfer behind (recorded).
			if (error instanceof putio.PutioError && error.status === 404) return putioItem(transfer, []);
			throw error;
		}
	});

/** The link holds the account's long-lived download token: made when a file is opened, never kept or logged. */
export const putioFileUrl = (token: string, fileId: string): Promise<string> =>
	putioCall(async () => {
		if (!/^[1-9]\d*$/.test(fileId)) throw new ProviderApiError('pt', 'That is not a put.io file.', 'invalid_id');
		return putio.getPutioDownloadUrl(token, Number(fileId));
	});

export const addPutio = (token: string, magnet: string): Promise<void> => putioCall(async () => void (await putio.addPutioTransfer(token, magnet)));

export const uploadPutio = (token: string, torrent: Blob): Promise<void> => putioCall(async () => void (await putio.uploadPutioTorrentFile(token, torrent)));

export const readPutioAccount = (token: string): Promise<Record<string, any>> => putioCall(async () => ({ ...(await putio.getPutioAccountInfo(token)) }));

export const checkPutio = (token: string): Promise<{ id?: string; label?: string }> =>
	putioCall(async () => {
		// No plan is no obstacle to signing in, as on DMM web: put.io says so on each add.
		const info = await putio.getPutioAccountInfo(token);
		return { id: String(info.user_id), label: info.username };
	});

let deletes: Promise<unknown> = Promise.resolve();
/**
 * The files, then the transfer; DMM web's handleDeletePtTorrent. One row at a time, whoever asks: put.io refuses a
 * cancel while another runs, and one 429 stands every call down for a minute. Never retried.
 */
export function deletePutio(token: string, itemId: string): Promise<void> {
	const run = deletes.then(() =>
		putioCall(async () => {
			const id = transferId(itemId);
			const transfer = await putio.getPutioTransfer(token, id);
			// 0 is the account's root folder.
			if (transfer.file_id && transfer.file_id > 0) await putio.deletePutioFiles(token, [transfer.file_id]);
			await putio.cancelPutioTransfers(token, [id]);
			// A cancel only stops these from seeding.
			if (['SEEDING', 'PREPARING_SEED', 'STOPPING'].includes(transfer.status ?? '')) await putio.removePutioTransfers(token, [id]);
		})
	);
	deletes = run.catch(() => undefined);
	return run;
}
