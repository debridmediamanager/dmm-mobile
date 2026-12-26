import { LoginRefused } from './music';
import type { CacheStore } from './titleIndex';
import { advance, emptyQueue, enqueue, jumpTo, moveInQueue, nowPlayingOf, removeAt, retreat, shuffleContext, startContext, unshuffleContext, upNextOf, withStreamUrl, type QueueState, type RepeatMode } from './web/components/music/player/queue';
import type { QueuedTrack } from './web/components/music/types';

const MAX_FAILED_IN_A_ROW = 5;
const PLAYED_AFTER_SECONDS = 30;
const REMOTE_SAVE_MS = 5000;
/** DMM web's PLAYER_STATE_VERSION: both read each other's saved player. */
const STATE_VERSION = 2;

/** What the mounted player view answers to. */
export interface MusicEngine {
	play(): void;
	pause(): void;
	seek(seconds: number): void;
}
/** What it plays; a new `id` is a new view, so an old one's late events are told apart. */
export interface MusicSource {
	id: number;
	uri: string;
	/** Seconds. */
	startAt: number;
}
interface Deps {
	resolve(item: QueuedTrack): Promise<string>;
	/** Once per play, after 30 s or half the track was heard. */
	played(item: QueuedTrack): void;
	store: CacheStore;
	remote?: { get(): Promise<unknown>; put(state: unknown): Promise<unknown> };
}
interface Saved {
	version?: number;
	queue: QueueState;
	repeatMode: RepeatMode;
	isShuffled: boolean;
	volume?: number;
}

// Stream links expire and an album's tracks are read again, so neither is saved.
const strip = ({ track, album }: QueuedTrack): QueuedTrack => ({ track, album: { ...album, tracks: [] } });
const parse = (value: unknown): Saved | null => {
	const state = value as Saved | null;
	if (!Array.isArray(state?.queue?.context) || !Array.isArray(state.queue.priority)) return null;
	return { ...state, queue: { ...emptyQueue, ...(state.version === STATE_VERSION ? state.queue : {}) } };
};
const loaded = (state: Saved | null) => Boolean(state && nowPlayingOf(state.queue));

/** DMM web's music player (MusicPlayerProvider.tsx) without its page: the queue, and what the hidden player view plays. */
export class MusicPlayer {
	queue: QueueState = emptyQueue;
	repeatMode: RepeatMode = 'off';
	isShuffled = false;
	isPlaying = false;
	isLoading = false;
	position = 0;
	duration = 0;
	/** Why the last track did not play. */
	error = '';
	source: MusicSource | null = null;
	engine: MusicEngine | null = null;

	private run = 0;
	private ids = 0;
	private volume = 1;
	private heard = { seconds: 0, at: 0, reported: false };
	private retried = false;
	/** Tracks in a row that did not play. */
	private failures = 0;
	private era = 0;
	private readonly pending = new WeakMap<QueuedTrack, Promise<string>>();
	private timer: ReturnType<typeof setTimeout> | null = null;
	private restoring: Promise<void> | null = null;
	private touched = false;
	private version = 0;
	private ticks = 0;
	private readonly listeners = new Set<() => void>();
	private readonly tickers = new Set<() => void>();

	constructor(private readonly deps: Deps) {}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};
	getVersion = (): number => this.version;
	/** The position alone, twice a second: only the clock draws again. */
	subscribeProgress = (listener: () => void): (() => void) => {
		this.tickers.add(listener);
		return () => this.tickers.delete(listener);
	};
	getProgress = (): number => this.ticks;
	private tick(): void {
		this.ticks++;
		this.tickers.forEach((listener) => listener());
	}
	private changed(): void {
		this.version++;
		this.listeners.forEach((listener) => listener());
	}

	get now(): QueuedTrack | null {
		return nowPlayingOf(this.queue)?.item ?? null;
	}
	get contextId(): string | null {
		return this.queue.contextId;
	}
	get upNext(): QueuedTrack[] {
		return upNextOf(this.queue);
	}

	/** This device's saved queue, else the account's; what was started meanwhile stays. */
	restore(): Promise<void> {
		this.restoring ??= (async () => {
			const { era } = this;
			let saved = await this.deps.store.read().then((text) => (text ? parse(JSON.parse(text)) : null)).catch(() => null);
			if (!loaded(saved)) {
				const remote = parse(await this.deps.remote?.get().catch(() => null));
				if (loaded(remote)) saved = remote;
			}
			if (!saved || this.touched || era !== this.era) return;
			this.queue = saved.queue;
			this.repeatMode = saved.repeatMode === 'all' || saved.repeatMode === 'one' ? saved.repeatMode : 'off';
			this.isShuffled = Boolean(saved.isShuffled);
			this.volume = saved.volume ?? 1;
			this.changed();
		})();
		return this.restoring;
	}

	private save(): void {
		const { queue, repeatMode, isShuffled, volume } = this;
		const state = { version: STATE_VERSION, queue: { ...queue, context: queue.context.map(strip), priority: queue.priority.map(strip), priorityItem: queue.priorityItem && strip(queue.priorityItem) }, repeatMode, isShuffled, volume };
		void this.deps.store.write(JSON.stringify(state)).catch(() => undefined);
		if (this.timer) clearTimeout(this.timer);
		// A queue past the route's 200 KB is refused and stays on this device.
		this.timer = setTimeout(() => void this.deps.remote?.put(state).catch(() => undefined), REMOTE_SAVE_MS);
	}
	private commit(queue: QueueState): void {
		this.touched = true;
		this.queue = queue;
		this.save();
		this.changed();
	}

	/** Signed out, or into another account: the next person must not find this queue. */
	reset(): void {
		this.era++;
		this.unload();
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		this.queue = emptyQueue;
		this.repeatMode = 'off';
		this.isShuffled = false;
		this.error = '';
		this.touched = false;
		this.restoring = null;
		void this.deps.store.write('').catch(() => undefined);
		this.changed();
	}

	private unload(): void {
		this.run++;
		this.source = null;
		this.isPlaying = this.isLoading = false;
		this.position = this.duration = 0;
		this.tick();
	}

	// One link per item, shared by the prefetch and the play after it.
	private link(item: QueuedTrack): Promise<string> {
		let url = this.pending.get(item);
		if (!url) {
			url = this.deps.resolve(item);
			this.pending.set(item, url);
			url.catch(() => this.pending.delete(item));
		}
		return url;
	}

	private async start(queue: QueueState, startAt = 0, byHand = true): Promise<void> {
		const run = ++this.run;
		this.source = null;
		this.isPlaying = false;
		this.isLoading = true;
		this.position = startAt;
		this.duration = 0;
		if (byHand) {
			this.failures = 0;
			this.error = '';
		}
		if (!startAt) {
			this.heard = { seconds: 0, at: 0, reported: false };
			this.retried = false;
		}
		this.commit(queue);
		this.tick();
		const item = this.now;
		if (!item) return this.unload();
		try {
			const uri = item.streamUrl ?? (await this.link(item));
			if (run !== this.run) return;
			if (!item.streamUrl) this.queue = withStreamUrl(this.queue, item, uri);
			this.source = { id: ++this.ids, uri, startAt };
			this.changed();
		} catch (error) {
			if (run === this.run) this.failed(error instanceof Error ? error.message : String(error), error instanceof LoginRefused);
		}
	}
	private failed(message: string, stop = false): void {
		this.error = message;
		const next = !stop && ++this.failures < MAX_FAILED_IN_A_ROW ? advance(this.queue, this.repeatMode === 'all' ? 'all' : 'off') : null;
		if (next) return void this.start(next, 0, false);
		this.unload();
		this.changed();
	}

	// ---- What the player view reports, by its source's id ----

	private current = (id: number) => this.source?.id === id;
	onPlaying(id: number): void {
		if (!this.current(id)) return;
		this.isPlaying = true;
		this.isLoading = false;
		this.changed();
		this.prefetch();
	}
	onPaused(id: number): void {
		if (!this.current(id)) return;
		this.isPlaying = false;
		this.changed();
	}
	onBuffer(id: number, buffering: boolean): void {
		if (!this.current(id) || this.isLoading === buffering) return;
		this.isLoading = buffering;
		this.changed();
	}
	onProgress(id: number, position: number, duration: number): void {
		if (!this.current(id)) return;
		this.position = position;
		this.duration = duration;
		// Only what was heard counts, so a jump to the end is no play.
		const step = position - this.heard.at;
		this.heard.at = position;
		if (step > 0 && step < 3) {
			this.heard.seconds += step;
			this.failures = 0;
		}
		if (!this.heard.reported && this.now && this.heard.seconds >= (duration > 0 ? Math.min(PLAYED_AFTER_SECONDS, duration / 2) : PLAYED_AFTER_SECONDS)) {
			this.heard.reported = true;
			this.deps.played(this.now);
		}
		this.tick();
	}
	onEnd(id: number): void {
		if (!this.current(id)) return;
		const next = advance(this.queue, this.repeatMode);
		if (next) return void this.start(next, 0, false);
		this.unload();
		this.changed();
	}
	/** A link can lapse in a long queue: a new one is asked for once, then the track is skipped. */
	onError(id: number, message = ''): void {
		if (!this.current(id) || !this.now) return;
		const { position } = this;
		const item = this.now;
		this.pending.delete(item);
		const fresh = (each: QueuedTrack) => (each === item ? { track: each.track, album: each.album } : each);
		const queue = { ...this.queue, context: this.queue.context.map(fresh), priorityItem: this.queue.priorityItem && fresh(this.queue.priorityItem) };
		if (!this.retried) {
			this.retried = true;
			return void this.start(queue, position || 0.01, false);
		}
		this.queue = queue;
		this.failed(message || 'This track could not be played.');
	}

	/** The next track's link, so skipping does not wait for it. */
	private prefetch(): void {
		const next = advance(this.queue, this.skipping);
		const item = next && nowPlayingOf(next)?.item;
		if (!item || item.streamUrl) return;
		void this.link(item).catch(() => undefined);
	}

	// ---- Controls ----

	/** Skipping by hand leaves repeat-one's track. */
	private get skipping(): RepeatMode {
		return this.repeatMode === 'one' ? 'off' : this.repeatMode;
	}
	playContext(items: QueuedTrack[], index: number, contextId: string, shuffled = this.isShuffled): void {
		if (!items.length) return;
		this.isShuffled = shuffled;
		void this.start(startContext(this.queue, items, index, contextId, shuffled));
	}
	/** Plays a list shuffled from a track picked at random. */
	shufflePlay = (items: QueuedTrack[], contextId: string): void => this.playContext(items, Math.floor(Math.random() * items.length), contextId, true);
	playNext = (items: QueuedTrack[]): void => this.commit(enqueue(this.queue, items, true));
	addToQueue = (items: QueuedTrack[]): void => this.commit(enqueue(this.queue, items, false));
	playAt = (position: number): void => void this.start(jumpTo(this.queue, position));
	removeAt = (position: number): void => this.commit(removeAt(this.queue, position));
	move = (from: number, to: number): void => this.commit(moveInQueue(this.queue, from, to));
	clear(): void {
		this.unload();
		this.error = '';
		this.commit(emptyQueue);
	}
	toggle(): void {
		if (this.isLoading && !this.source) {
			this.unload();
			return this.changed();
		}
		if (this.isPlaying) return this.engine?.pause();
		// Nothing loaded, as after a restart or a film: from where it was left.
		if (!this.source) return this.now ? void this.start(this.queue, this.position) : undefined;
		this.engine?.play();
	}
	next(): void {
		const next = advance(this.queue, this.skipping);
		if (next) void this.start(next);
	}
	/** The track before, or this one from its start once 3 s in. */
	previous(): void {
		const back = this.position > 3 ? null : retreat(this.queue);
		if (back) void this.start(back);
		else this.seek(0);
	}
	seek(seconds: number): void {
		const to = Math.max(0, this.duration ? Math.min(seconds, this.duration) : seconds);
		this.position = this.heard.at = to;
		this.engine?.seek(to);
		this.tick();
	}
	toggleShuffle(): void {
		this.isShuffled = !this.isShuffled;
		this.commit((this.isShuffled ? shuffleContext : unshuffleContext)(this.queue));
	}
	cycleRepeat(): void {
		this.repeatMode = this.repeatMode === 'off' ? 'all' : this.repeatMode === 'all' ? 'one' : 'off';
		this.commit(this.queue);
	}
	/** A film starts: the view goes, or picture in picture's play button would start both. The place is kept. */
	suspend(): void {
		if (!this.source && !this.isLoading) return;
		const { position } = this;
		this.unload();
		this.position = position;
		this.changed();
	}
}
