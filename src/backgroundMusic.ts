import { requireOptionalNativeModule } from 'expo';
import type { MusicEngine } from './musicPlayer';

/** What the system's media controls show for a track. */
export interface NativeTrack {
	id: number;
	uri: string;
	/** Seconds. */
	startAt: number;
	title: string;
	artist: string;
	album: string;
	artwork?: string;
}
type Events = {
	onPlaying(event: { id: number }): void;
	onPaused(event: { id: number }): void;
	onBuffer(event: { id: number; isBuffering: boolean }): void;
	onProgress(event: { id: number; currentTime: number; duration: number }): void;
	onEnd(event: { id: number }): void;
	onError(event: { id: number; message?: string }): void;
	onNext(event: { id: number }): void;
	onPrevious(event: { id: number }): void;
};
interface NativeMusic {
	load(track: NativeTrack): Promise<void>;
	play(): Promise<void>;
	pause(): Promise<void>;
	seek(seconds: number): Promise<void>;
	stop(): Promise<void>;
	addListener<Name extends keyof Events>(name: Name, listener: Events[Name]): { remove(): void };
}

/** The player that goes on in the background (modules/dmm-music). Null in installs from before it: the films' player plays there. */
export const backgroundMusic = requireOptionalNativeModule<NativeMusic>('DmmMusic');

export const backgroundEngine = (native: NativeMusic): MusicEngine => ({
	play: () => void native.play().catch(() => undefined),
	pause: () => void native.pause().catch(() => undefined),
	seek: (seconds) => void native.seek(seconds).catch(() => undefined),
});
