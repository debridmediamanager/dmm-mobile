import * as IntentLauncher from 'expo-intent-launcher';
import { handOver } from './saveFiles';
import { icsOf, type ScheduledEpisode } from './schedule';

const FLAG_GRANT_READ_URI_PERMISSION = 1;

/** Hands an .ics to the calendar app: Android passes it as content:// with leave to read it. */
export async function openIcs(episodes: readonly ScheduledEpisode[], name: string): Promise<void> {
	const file = await handOver(`${name}.ics`, icsOf(episodes, Date.now()));
	// Android's module has contentUri; its types leave it out.
	const data = (file as unknown as { contentUri: string }).contentUri;
	await IntentLauncher.startActivityAsync('android.intent.action.VIEW', { data, type: 'text/calendar', flags: FLAG_GRANT_READ_URI_PERMISSION }).catch(() => {
		throw new Error('No app here opens calendar files.');
	});
}
