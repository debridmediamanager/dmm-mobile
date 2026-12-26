import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useState } from 'react';
import { Platform } from 'react-native';
import { useApp } from '../AppContext';
import { CAST_SERVICES } from '../cast';
import type { RootStackParamList } from '../navigation';
import { API_DOCS_URL, BROWSER_EXTENSIONS, COPYRIGHT_URL, DISCORD_URL, REDDIT_URL, speedTests } from '../toolLinks';
import { ActionSheet } from '../ui';
import { Heading, ToolPage, ToolRow, useOpenLink } from './toolParts';

/** What DMM web has around the library, in one list. */
export function ToolsScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Tools'>) {
	const { snapshot } = useApp();
	const first = CAST_SERVICES.find(({ id }) => id !== 'en' && snapshot.connected[id])?.id ?? 'rd';
	return (
		<ToolPage title="Tools">
			<ToolRow preferred icon="cast" title="DMM Cast" detail="Your releases in Stremio" onPress={() => navigation.navigate('Cast', { service: first })} />
			<ToolRow icon="connection" title="Connect other apps" detail="Radarr, Sonarr, Prowlarr, Jellyfin, Emby, AI apps" onPress={() => navigation.navigate('ConnectApps')} />
			<ToolRow icon="television" title="Link a TV" detail="Send your logins to DMM on a TV" onPress={() => navigation.navigate('LinkDevice', { kind: 'tv' })} />
			<ToolRow icon="kodi" title="Link Kodi" onPress={() => navigation.navigate('LinkDevice', { kind: 'kodi' })} />
			{/* A TV has neither a file picker nor a place to save to. */}
			{Platform.isTV ? null : <ToolRow icon="file-lock-outline" title="Clean an NZB" detail="Removes what identifies you" onPress={() => navigation.navigate('CleanNzb')} />}
			<Heading>Setup</Heading>
			<ToolRow icon="compass-outline" title="Choose your setup" onPress={() => navigation.navigate('ChooseSetup')} />
			{Platform.isTV ? null : <ToolRow icon="docker" title="zurg with rex or Plex" detail="Docker Compose files" onPress={() => navigation.navigate('ComposeSetup')} />}
			<Heading>Is it down?</Heading>
			<ToolRow icon="pulse" title="Real-Debrid status" onPress={() => navigation.navigate('ServiceStatus', { service: 'rd' })} />
			<ToolRow icon="pulse" title="TorBox status" onPress={() => navigation.navigate('ServiceStatus', { service: 'tb' })} />
			<SpeedTest />
			<Heading>Community</Heading>
			<Community />
			<Heading>More from DMM</Heading>
			<More onCopyright={() => navigation.navigate('Copyright')} />
		</ToolPage>
	);
}

function SpeedTest() {
	const open = useOpenLink();
	const [picking, setPicking] = useState(false);
	const tests = speedTests(Platform.isTV);
	if (!tests.length) return null;
	return (
		<>
			<ToolRow icon="speedometer" title="Speed test" detail="Lag or buffering? Try smaller files, or check your connection" onPress={() => setPicking(true)} />
			{picking ? <ActionSheet title="Check your connection speed" actions={tests.map(([label, url]) => ({ label, onPress: () => open(`${label} speed test`, url) }))} onClose={() => setPicking(false)} /> : null}
		</>
	);
}

function Community() {
	const open = useOpenLink();
	return (
		<>
			<ToolRow icon="chat-outline" title="Discord" detail="Help and news" onPress={() => open('DMM on Discord', DISCORD_URL)} />
			<ToolRow icon="reddit" title="Reddit" detail="r/debridmediamanager" onPress={() => open('r/debridmediamanager', REDDIT_URL)} />
		</>
	);
}

function More({ onCopyright }: { onCopyright: () => void }) {
	const open = useOpenLink();
	const [picking, setPicking] = useState(false);
	return (
		<>
			<ToolRow icon="puzzle-outline" title="Browser extension" detail="DMM on the pages you browse, on a computer" onPress={() => setPicking(true)} />
			<ToolRow icon="api" title="API docs" detail="For your own tools" onPress={() => open('DMM API docs', API_DOCS_URL)} />
			{/* A long form: a TV shows the page's code for a phone. */}
			<ToolRow icon="copyright" title="Report copyright infringement" onPress={() => (Platform.isTV ? open('Report copyright infringement', COPYRIGHT_URL) : onCopyright())} />
			{picking ? <ActionSheet title="Browser extension" actions={BROWSER_EXTENSIONS.map(([label, url]) => ({ label, onPress: () => open(`DMM for ${label}`, url) }))} onClose={() => setPicking(false)} /> : null}
		</>
	);
}
