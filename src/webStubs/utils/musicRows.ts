import type { MusicTrack } from '../pages/api/music/library';

/** The signed-in user's music rows (dmm src/utils/musicRows.ts); the module itself reads the database. */
export interface MusicAlbumSummary {
	/** null when no release of the album is left in the catalog. */
	hash: string | null;
	mbid: string;
	artistMbid: string | null;
	artist: string;
	album: string;
	year: number | null;
	coverUrl: string | null;
	trackCount: number;
}

export interface MusicTrackRow {
	/** null when the file is gone or its torrent is blocked. */
	track: MusicTrack | null;
	album: MusicAlbumSummary | null;
}

export interface MusicPlaylistSummary {
	id: string;
	name: string;
	description: string | null;
	trackCount: number;
	coverUrl: string | null;
	updatedAt: string;
}
