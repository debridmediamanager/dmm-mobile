import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Platform, View } from 'react-native';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useApp } from '../AppContext';
import { backgroundEngine, backgroundMusic } from '../backgroundMusic';
import { LoginRefused } from '../music';
import { musicLogin, musicPlayer, resetMusic } from '../musicStore';
import Video, { type PlayerRef } from '../video';
import { trackTitle } from '../web/components/music/utils';
import { errorText } from '../offline';

/** Music's player, over every page while a track is loaded: it hands the queue's track to the device and reports back. */
export function MusicHost() {
	const { snapshot, ready, loginScope, providerAccount } = useApp();
	const account = useRef<string | undefined>(undefined);
	const connected = snapshot.connected.rd;

	musicLogin.current = async () => {
		const still = loginScope('rd');
		const login = connected && (await providerAccount('rd'));
		if (!login) throw new LoginRefused('Music plays through Real-Debrid. Log in to it first.');
		return { token: login.token, account: login.id, still };
	};
	const label = snapshot.labels?.rd;
	useEffect(() => {
		if (!ready) return;
		const now = connected ? (label ?? '') : undefined;
		// Out of Real-Debrid, or into another account: neither the queue nor the library is the next one's.
		if (account.current !== undefined && now !== account.current && !(connected && account.current === '')) resetMusic();
		account.current = now;
	}, [ready, connected, label]);

	// The browser preview has no player of its own.
	if (Platform.OS === 'web') return null;
	return backgroundMusic ? <BackgroundPlayer native={backgroundMusic} /> : <ForegroundPlayer />;
}

/** Plays on with the app in the background or the screen off, with the system's media controls. */
function BackgroundPlayer({ native }: { native: NonNullable<typeof backgroundMusic> }) {
	useSyncExternalStore(musicPlayer.subscribe, musicPlayer.getVersion);
	const { source, isLoading } = musicPlayer;

	useEffect(() => {
		musicPlayer.engine = backgroundEngine(native);
		const listeners = [
			native.addListener('onPlaying', ({ id }) => musicPlayer.onPlaying(id)),
			native.addListener('onPaused', ({ id }) => musicPlayer.onPaused(id)),
			native.addListener('onBuffer', ({ id, isBuffering }) => musicPlayer.onBuffer(id, isBuffering)),
			native.addListener('onProgress', ({ id, currentTime, duration }) => musicPlayer.onProgress(id, currentTime, duration)),
			native.addListener('onEnd', ({ id }) => musicPlayer.onEnd(id)),
			native.addListener('onError', ({ id, message }) => musicPlayer.onError(id, message)),
			native.addListener('onNext', () => musicPlayer.next()),
			native.addListener('onPrevious', () => musicPlayer.previous()),
		];
		return () => {
			listeners.forEach((listener) => listener.remove());
			musicPlayer.engine = null;
			void native.stop().catch(() => undefined);
		};
	}, [native]);

	const loaded = useRef(0);
	useEffect(() => {
		if (source) {
			// Buffering turns `isLoading` as well: the same track is not loaded twice.
			if (loaded.current === source.id) return;
			const { now } = musicPlayer;
			loaded.current = source.id;
			void native
				.load({ ...source, title: now ? trackTitle(now.track) : '', artist: now?.album.artist ?? '', album: now?.album.album ?? '', artwork: now?.album.coverUrl ?? undefined })
				.catch((error: unknown) => musicPlayer.onError(source.id, errorText(error)));
		} else if (loaded.current) {
			// The next track's link is on its way: only quiet, since a stopped service cannot start again in the background.
			if (isLoading) return void native.pause().catch(() => undefined);
			loaded.current = 0;
			void native.stop().catch(() => undefined);
		}
	}, [native, source, isLoading]);
	return null;
}

/** Installs without modules/dmm-music: the films' player, which stops with the app in the background, so the screen is kept on. */
function ForegroundPlayer() {
	const engine = useRef<PlayerRef>(null);
	useSyncExternalStore(musicPlayer.subscribe, musicPlayer.getVersion);
	const { source, isPlaying } = musicPlayer;
	useEffect(() => {
		musicPlayer.engine = { play: () => engine.current?.play(), pause: () => engine.current?.pause(), seek: (seconds) => engine.current?.seek(seconds) };
		return () => void (musicPlayer.engine = null);
	}, []);
	useEffect(() => {
		if (!isPlaying) return;
		void activateKeepAwakeAsync('music').catch(() => undefined);
		return () => void deactivateKeepAwake('music').catch(() => undefined);
	}, [isPlaying]);

	if (!source) return null;
	const { id } = source;
	return (
		<View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}>
			<Video
				key={id}
				ref={engine}
				style={{ width: 1, height: 1 }}
				source={{ uri: source.uri, isNetwork: true, mediaOptions: source.startAt ? [`:start-time=${source.startAt}`] : [] }}
				onPlaying={() => musicPlayer.onPlaying(id)}
				onPaused={() => musicPlayer.onPaused(id)}
				onBuffer={(event) => musicPlayer.onBuffer(id, Boolean(event.isBuffering))}
				onProgress={(event) => musicPlayer.onProgress(id, event.currentTime, event.duration)}
				onEnd={() => musicPlayer.onEnd(id)}
				onError={(event) => musicPlayer.onError(id, event.message)}
			/>
		</View>
	);
}
