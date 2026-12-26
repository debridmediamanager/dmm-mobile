import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Platform, View } from 'react-native';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useApp } from '../AppContext';
import { LoginRefused } from '../music';
import { musicLogin, musicPlayer, resetMusic } from '../musicStore';
import Video, { type PlayerRef } from '../video';

/**
 * Music's player view, over every page while a track is loaded. It is the films' player, which stops with the app in the
 * background, so the screen is kept on while music plays.
 */
export function MusicHost() {
	const { snapshot, ready, loginForDmm } = useApp();
	const engine = useRef<PlayerRef>(null);
	const account = useRef<string | undefined>(undefined);
	useSyncExternalStore(musicPlayer.subscribe, musicPlayer.getVersion);
	const { source, isPlaying } = musicPlayer;
	const connected = snapshot.connected.rd;

	musicLogin.current = async () => {
		if (!connected) throw new LoginRefused('Music plays through Real-Debrid. Log in to it first.');
		const credential = await loginForDmm('rd');
		return { token: credential.token, account: credential.label ?? '' };
	};
	const label = snapshot.labels?.rd;
	useEffect(() => {
		if (!ready) return;
		const now = connected ? (label ?? '') : undefined;
		// Out of Real-Debrid, or into another account: neither the queue nor the library is the next one's.
		if (account.current !== undefined && now !== account.current && !(connected && account.current === '')) resetMusic();
		account.current = now;
	}, [ready, connected, label]);

	useEffect(() => {
		musicPlayer.engine = { play: () => engine.current?.play(), pause: () => engine.current?.pause(), seek: (seconds) => engine.current?.seek(seconds) };
		return () => void (musicPlayer.engine = null);
	}, []);
	useEffect(() => {
		if (!isPlaying) return;
		void activateKeepAwakeAsync('music').catch(() => undefined);
		return () => void deactivateKeepAwake('music').catch(() => undefined);
	}, [isPlaying]);

	// The browser preview has no player of its own.
	if (!source || Platform.OS === 'web') return null;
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
