/** What of DMM web's UsenetResult reaches a client (dmm src/services/nzb2rd.ts). */
export interface UsenetResult {
	id: string;
	title: string;
	size: number;
	isPack?: boolean;
	pubDate?: string;
	category?: string[];
}
