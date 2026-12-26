import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Platform } from 'react-native';
import { useApp } from '../AppContext';
import { CAST_SERVICES } from '../cast';
import type { RootStackParamList } from '../navigation';
import { Heading, ToolPage, ToolRow } from './toolParts';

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
		</ToolPage>
	);
}
