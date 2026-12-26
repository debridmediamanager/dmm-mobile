/**
 * expo-file-system 58 in memory, as its Android code behaves (FileSystemModule.kt, fsops/CopyMoveStrategy.kt): write() and
 * copy() settle later, and a copy into a folder either refuses a taken name or deletes what has it, a folder included.
 */
export const disk = new Map<string, string | null>();
/** Native errors to throw, by method. */
export const faults: Partial<Record<'write' | 'copy' | 'writeBytes', Error>> = {};
export const resetDisk = () => {
	disk.clear();
	for (const name of Object.keys(faults) as (keyof typeof faults)[]) delete faults[name];
};
const later = async (method: keyof typeof faults) => {
	await new Promise((resolve) => setTimeout(resolve, 1));
	if (faults[method]) throw faults[method];
};
const remove = (path: string) => [...disk.keys()].forEach((key) => (key === path || key.startsWith(`${path}/`)) && disk.delete(key));

class Entry {
	uri: string;
	constructor(...parts: (string | Entry)[]) {
		this.uri = parts.map((part) => (typeof part === 'string' ? part : part.uri)).join('/');
	}
	get name() {
		return this.uri.split('/').pop()!;
	}
	get exists() {
		return disk.has(this.uri);
	}
	delete() {
		if (!this.exists) throw new Error(`uri '${this.uri}' does not exist`);
		remove(this.uri);
	}
}
export class Directory extends Entry {
	create({ idempotent = false } = {}) {
		if (this.exists && !idempotent) throw new Error('directory already exists or could not be created');
		disk.set(this.uri, null);
	}
	createFile(name: string, _mimeType: string | null) {
		const file = new File(this, name);
		file.create();
		return file;
	}
	static pickDirectoryAsync = async () => new Directory('picked');
}
export class File extends Entry {
	get contentUri() {
		return `content://${this.uri}`;
	}
	get size() {
		return disk.get(this.uri)?.length ?? 0;
	}
	create({ overwrite = false } = {}) {
		if (this.exists && !overwrite) throw new Error('it already exists');
		disk.set(this.uri, '');
	}
	async write(content: string | Uint8Array) {
		await later('write');
		disk.set(this.uri, typeof content === 'string' ? content : new TextDecoder().decode(content));
	}
	async text() {
		return disk.get(this.uri)!;
	}
	async copy(folder: Directory, { overwrite = false } = {}) {
		await later('copy');
		const target = `${folder.uri}/${this.name}`;
		if (disk.has(target)) {
			if (!overwrite) throw new Error("Call to function 'FileSystemFile.copy' has been rejected.\n→ Caused by: Destination already exists");
			remove(target);
		}
		disk.set(target, disk.get(this.uri)!);
	}
	rename(name: string) {
		const text = disk.get(this.uri)!;
		disk.delete(this.uri);
		this.uri = `${this.uri.slice(0, this.uri.lastIndexOf('/'))}/${name}`;
		disk.set(this.uri, text);
	}
	open() {
		return {
			writeBytes: async (bytes: Uint8Array) => {
				await later('writeBytes');
				disk.set(this.uri, disk.get(this.uri)! + new TextDecoder().decode(bytes));
			},
			close: () => undefined,
		};
	}
	digest = async () => 'md5';
}
export const FileMode = { WriteOnly: 'w' };
export const Paths = { cache: 'cache' };
