import { File, type Directory } from 'expo-file-system';
import { saveInto } from './saveFiles';
import type { MusicAlbum, MusicTrack } from './webStubs/pages/api/music/library';

/** Two discs both have a "01. …": the disc goes in front, or one would replace the other. */
export function trackFileName(track: MusicTrack, tracks: readonly MusicTrack[]): string {
	const name = track.filename.split('/').pop() || track.filename;
	return new Set(tracks.map(({ disc }) => disc ?? 1)).size > 1 ? `${track.disc ?? 1}-${name}` : name;
}

/** Saves tracks one at a time into a folder. A track that fails is named and the rest go on. */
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
		}
	}
	return { saved, failed };
}
