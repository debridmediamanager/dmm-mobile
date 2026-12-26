import { Platform } from 'react-native';

export interface OutFile {
	name: string;
	mimeType: string;
	content: string | Uint8Array;
}

/** Saves files to a folder picked for them. Answers how many were saved: 0 when no folder was picked. */
export async function saveFiles(files: readonly OutFile[]): Promise<number> {
	if (Platform.OS === 'web') {
		for (const { name, mimeType, content } of files) {
			const url = URL.createObjectURL(new Blob([content as BlobPart], { type: mimeType }));
			Object.assign(document.createElement('a'), { href: url, download: name }).click();
			setTimeout(() => URL.revokeObjectURL(url), 30_000);
		}
		return files.length;
	}
	const { Directory } = await import('expo-file-system');
	let folder: InstanceType<typeof Directory>;
	try {
		folder = await Directory.pickDirectoryAsync();
	} catch (error) {
		// Backing out of the picker is an answer, not a failure.
		if (/cancel/i.test(error instanceof Error ? error.message : String(error))) return 0;
		throw error;
	}
	for (const { name, mimeType, content } of files) await folder.createFile(name, mimeType).write(content);
	return files.length;
}
