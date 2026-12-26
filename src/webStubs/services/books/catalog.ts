/** What DMM's book download route sends about one file; the module itself reads the database. */
export type BookRecord = {
	rdHeaderOffset?: number;
	md5: string | null;
	id: number;
	btih: string;
	path: string;
	member: 'tar' | 'zip' | null;
	memberOffset: number | null;
	size: number;
	title: string;
	author: string;
	ext: string;
};
