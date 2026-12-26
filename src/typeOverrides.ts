import { releaseKey, setTypesByHand } from './core';
import type { LibraryItem, MediaType } from './model';
import { documentStore } from './playback';
import type { CacheStore } from './titleIndex';

/** Film, show or other, set by hand on a library row (DMM web's type button). Kept on this device, as web keeps it in the browser. */
export class TypeOverrides {
	private types = new Map<string, MediaType>();
	private version = 0;
	private listeners = new Set<() => void>();

	constructor(private readonly store: CacheStore = documentStore('media-types-v1.json')) {}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};
	getVersion = (): number => this.version;

	async load(): Promise<void> {
		try {
			const saved = JSON.parse((await this.store.read()) ?? '{}') as Record<string, MediaType>;
			this.types = new Map(Object.entries(saved).filter(([, type]) => ['movie', 'tv', 'other'].includes(type)));
		} catch {
			// Unreadable: every type comes from its name again.
		}
		this.changed();
	}

	has = (item: LibraryItem): boolean => this.types.has(releaseKey(item));

	/** `null` goes back to the type the name says. */
	async set(item: LibraryItem, type: MediaType | null): Promise<void> {
		const next = new Map(this.types);
		if (type) next.set(releaseKey(item), type);
		else next.delete(releaseKey(item));
		this.types = next;
		this.changed();
		await this.store.write(JSON.stringify(Object.fromEntries(next)));
	}

	private changed(): void {
		setTypesByHand(this.types);
		this.version += 1;
		this.listeners.forEach((listener) => listener());
	}
}

export const typeOverrides = new TypeOverrides();
