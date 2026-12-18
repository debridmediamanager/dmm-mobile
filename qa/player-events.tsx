/**
 * Entry of qa/player-events.sh. Plays clip A in the built-in player's VLCPlayer and checks the events the player
 * screen relies on: Playing, a duration, the audio tracks as the screen lists them (a "Disable" entry with id -1,
 * the file's track selected), a seek near the end, and End when it finishes. Writes PASS or FAIL with the reason.
 */
import { useEffect, useRef, useState } from 'react';
import { Text } from 'react-native';
import { registerRootComponent } from 'expo';
import { File, Paths } from 'expo-file-system';
import VLCPlayer, { type VLCPlayerRef, type VLCPlayerTracks } from '@lunarr/vlc-player';

const WAIT_MS = 45_000;
const SEEK_TO_S = 16;
const report = (line: string) => {
	const file = new File(Paths.document, 'player-events.txt');
	if (!file.exists) file.create();
	file.write(line);
};
const clip = new File(Paths.bundle, 'player-events', 'a.mkv').uri;

const tracksProblem = (tracks: VLCPlayerTracks): string | null => {
	if (!tracks.audio.some((track) => track.id === -1)) return `no "Disable" audio entry in ${JSON.stringify(tracks.audio)}`;
	if (!tracks.audio.some((track) => track.id !== -1)) return 'the file’s audio track is not listed';
	if (tracks.audioIndex === -1) return 'no audio track selected';
	if (!tracks.audio.some((track) => track.id === tracks.audioIndex)) return `the selected audio id ${tracks.audioIndex} is not listed`;
	return null;
};

function PlayerEvents() {
	const [done, setDone] = useState(false);
	const player = useRef<VLCPlayerRef>(null);
	const seen = useRef({ playing: false, duration: 0, tracks: false, seeked: false, reached: false });
	const finish = (line: string) => {
		if (done) return;
		report(line);
		setDone(true);
	};
	useEffect(() => {
		const timer = setTimeout(() => finish(`FAIL: no End in ${WAIT_MS / 1000} s, saw ${JSON.stringify(seen.current)}`), WAIT_MS);
		return () => clearTimeout(timer);
	});

	if (done) return <Text>done</Text>;
	return (
		<VLCPlayer
			ref={player}
			style={{ flex: 1 }}
			source={{ uri: clip }}
			continueAudioInBackground={false}
			showNowPlaying={false}
			progressUpdateInterval={250}
			onPlaying={() => {
				seen.current.playing = true;
				if (!seen.current.tracks) player.current?.getTracks();
			}}
			onTracks={(tracks) => {
				if (seen.current.tracks) return;
				seen.current.tracks = true;
				const problem = tracksProblem(tracks);
				if (problem) finish(`FAIL: ${problem}`);
			}}
			onProgress={({ currentTime, duration }) => {
				if (duration > 0) seen.current.duration = duration;
				if (seen.current.tracks && duration > 0 && !seen.current.seeked) {
					seen.current.seeked = true;
					player.current?.seek(SEEK_TO_S);
				}
				if (seen.current.seeked && currentTime >= SEEK_TO_S) seen.current.reached = true;
			}}
			onEnd={() => {
				const s = seen.current;
				if (!s.playing) finish('FAIL: End without Playing');
				else if (s.duration < 19) finish(`FAIL: duration ${s.duration} s, the clip is 20 s`);
				else if (!s.reached) finish(`FAIL: End before the seek to ${SEEK_TO_S} s was reached`);
				else finish(`PASS: Playing, ${s.duration} s, tracks, seek to ${SEEK_TO_S} s and End`);
			}}
			onError={() => finish('FAIL: Error')}
		/>
	);
}

registerRootComponent(PlayerEvents);
