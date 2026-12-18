/**
 * Entry of qa/player-resume.sh. Opens clip A (20 s) at a resume point, as the player screen does with
 * `:start-time`, and writes PASS once the clock reads past the resume point with the whole clip's duration.
 * libVLC 4 counts time from `:start-time` and drops a seek made before its clock runs, so a resumed video
 * reported 0:02 of 0:08 here (2026-12-18).
 */
import { useEffect, useRef, useState } from 'react';
import { Text } from 'react-native';
import { registerRootComponent } from 'expo';
import { File, Paths } from 'expo-file-system';
import VLCPlayer from '@lunarr/vlc-player';

const WAIT_MS = 30_000;
const RESUME_S = 12;
const report = (line: string) => {
	const file = new File(Paths.document, 'player-resume.txt');
	if (!file.exists) file.create();
	file.write(line);
};
const clip = new File(Paths.bundle, 'player-resume', 'a.mkv').uri;

function PlayerResume() {
	const [done, setDone] = useState(false);
	const seen = useRef<{ time: number; duration: number }[]>([]);
	const finish = (line: string) => {
		if (done) return;
		report(line);
		setDone(true);
	};
	useEffect(() => {
		const timer = setTimeout(() => finish(`FAIL: never played on past ${RESUME_S} s, progress ${JSON.stringify(seen.current.slice(-6))}`), WAIT_MS);
		return () => clearTimeout(timer);
	});

	if (done) return <Text>done</Text>;
	return (
		<VLCPlayer
			style={{ flex: 1 }}
			source={{ uri: clip, mediaOptions: [`:start-time=${RESUME_S}`] }}
			continueAudioInBackground={false}
			showNowPlaying={false}
			progressUpdateInterval={250}
			onProgress={({ currentTime, duration }) => {
				seen.current.push({ time: currentTime, duration });
				if (duration <= 0) return;
				const low = seen.current.find((entry) => entry.duration > 0 && entry.time < RESUME_S);
				if (low) finish(`FAIL: reported ${low.time} s of ${low.duration} s after resuming at ${RESUME_S} s`);
				else if (duration < 19) finish(`FAIL: duration ${duration} s, the clip is 20 s`);
				else if (currentTime >= RESUME_S + 2) finish(`PASS: resumed at ${RESUME_S} s and played on to ${currentTime} s of ${duration} s`);
			}}
			onError={() => finish('FAIL: Error')}
		/>
	);
}

registerRootComponent(PlayerResume);
