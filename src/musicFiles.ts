import { File, type Directory } from 'expo-file-system';
import { DeviceLoginError } from './auth';
import { LoginRefused, RateLimited, type MusicLogin } from './music';
import { NotStored, saveInto } from './saveFiles';
import type { MusicAlbum, MusicTrack } from './webStubs/pages/api/music/library';

/** Two discs both have a "01. …": the disc goes in front, or one would replace the other. */
export function trackFileName(track: MusicTrack, tracks: readonly MusicTrack[]): string {
	const name = track.filename.split('/').pop() || track.filename;
	return new Set(tracks.map(({ disc }) => disc ?? 1)).size > 1 ? `${track.disc ?? 1}-${name}` : name;
}

/** The current token, for as long as the account is the one a download started with. */
export function oneAccount(login: () => Promise<MusicLogin>): () => Promise<string> {
	let started = '';
	return async () => {
		const { token, account } = await login();
		started ||= account;
		if (account !== started) throw new LoginRefused('Real-Debrid was switched to another account.');
		return token;
	};
}

/** What every track after this one would meet as well; a connection that dropped can be back by then. */
const endsAll = (error: unknown): boolean =>
	error instanceof DeviceLoginError ? error.code !== 'network' : [LoginRefused, RateLimited, NotStored].some((kind) => error instanceof kind);

/** Saves tracks one at a time into a folder. A track that fails is named and the rest go on, unless they would all fail alike. */
export async function saveTracks(
	album: Pick<MusicAlbum, 'tracks'>,
	tracks: readonly MusicTrack[],
	folder: Directory,
	link: (track: MusicTrack) => Promise<string>,
	onTrack: (index: number) => void,
	signal: AbortSignal
): Promise<{ saved: number; failed: { track: MusicTrack; message: string }[] }> {
	let saved = 0;
	const failed: { track: MusicTrack; message: string }[] = [];
	for (const [index, track] of tracks.entries()) {
		if (signal.aborted) break;
		onTrack(index);
		try {
			const url = await link(track);
			await saveInto(folder, trackFileName(track, album.tracks), async (file) => {
				await File.downloadFileAsync(url, file, { signal });
				if (track.bytes && file.size !== track.bytes) throw new Error('The file is not complete.');
			});
			saved++;
		} catch (error) {
			if (signal.aborted) break;
			failed.push({ track, message: error instanceof Error ? error.message : String(error) });
			if (endsAll(error)) break;
		}
	}
	return { saved, failed };
}
