/** The music catalogue's rows (dmm src/services/musicCatalog.ts); the module itself reads the database. */
export interface MusicTrack {
	/** "hash-fileId" */
	id: string;
	hash: string;
	fileId: number;
	link: string;
	path: string;
	bytes: number;
	trackNumber: number | null;
	/** For downloads only: never shown. */
	filename: string;
	/** The MusicBrainz title, else null: never the file's name. */
	title?: string | null;
	durationMs?: number | null;
	disc?: number | null;
}

export interface MusicAlbum {
	hash: string;
	mbid: string;
	artistMbid: string | null;
	artist: string;
	album: string;
	year: number | null;
	coverUrl: string | null;
	tracks: MusicTrack[];
	totalBytes: number;
	trackCount: number;
	primaryType?: string | null;
	genres?: string[];
	mbTrackCount?: number | null;
	/** A box set or discography: at least twice as many files as the release has tracks. */
	pack?: boolean;
}
