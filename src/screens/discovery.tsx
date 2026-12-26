import { useState } from 'react';
import { Alert, Linking, Platform, Text, View } from 'react-native';
import { useApp } from '../AppContext';
import type { CalendarEpisode } from '../calendar';
import { adoptLinked, castStore } from '../castStore';
import { DMM_PAGE_LINK, showsSearchTab } from '../dmmPages';
import { dmmPageUrl } from '../search';
import type { BrowserState } from '../sync';
import { useAppTheme } from '../theme';
import { DMM_ORIGIN } from '../tvLink';
import { Pressable, QrCode, styles } from '../ui';
import { BrowseScreen } from './BrowseScreen';
import { CastButton } from './castParts';
import { CastLinksScreen } from './CastLinksScreen';
import { CastScreen } from './CastScreen';
import { ChooseSetupScreen } from './ChooseSetupScreen';
import { CleanNzbScreen } from './CleanNzbScreen';
import { ComposeScreen } from './ComposeScreen';
import { ConnectScreen } from './ConnectScreen';
import { AnimeScreen, ExploreScreen, ShelvesScreen, TitleExtras } from './ExploreScreen';
import { LinkDeviceScreen } from './LinkDeviceScreen';
import { PrefsScreen } from './PrefsScreen';
import { QrSheet } from './QrSheet';
import { SearchScreen } from './SearchScreen';
import { StatusScreen } from './StatusScreen';
import { ToolsScreen } from './ToolsScreen';

// Metro resolves discovery.ios.ts instead on iPhone, iPad and Apple TV.
export const discovery = DMM_PAGE_LINK === 'none' ? null : {
	BrowseScreen,
	ExploreScreen,
	ShelvesScreen,
	AnimeScreen,
	PrefsScreen,
	ToolsScreen,
	CastScreen,
	CastLinksScreen,
	ConnectScreen,
	LinkDeviceScreen,
	CleanNzbScreen,
	ChooseSetupScreen,
	ComposeScreen,
	StatusScreen,
	CastButton,
	adoptLinked: (state: BrowserState) => adoptLinked(state),
	forgetCast: () => castStore.clear(),
	TitleExtras,
	SearchScreen: showsSearchTab(DMM_PAGE_LINK) ? SearchScreen : null,
	OnDmm,
	QrSheet,
	openSeason,
	link: DMM_PAGE_LINK,
	missingEpisode: DMM_PAGE_LINK === 'qr' ? 'Not in your library · QR code for DMM' : 'Not in your library · Open on DMM',
};

async function openSeason(ep: CalendarEpisode, browserState: () => Promise<BrowserState>, setQr: (qr: { title: string; url: string }) => void) {
	const path = `/show/${ep.imdbId}/${ep.season}`;
	// A TV has no browser: the plain page as a QR code, never with a sign-in code a phone would take the TV's logins from.
	if (DMM_PAGE_LINK === 'qr') return setQr({ title: `${ep.show} season ${ep.season}`, url: `${DMM_ORIGIN}${path}` });
	await Linking.openURL(await dmmPageUrl(path, await browserState()));
}

/**
 * Where a title the library lacks is found: its DMM page, opened in the browser signed in as the app (Search's handoff).
 * A TV has no browser: a QR code of the plain page for a phone, never with a handoff code, which would sign that phone in
 * with the TV's logins.
 */
function OnDmm({ imdbId, kind }: { imdbId: string; kind: 'movie' | 'tv' }) {
	const theme = useAppTheme();
	const { browserState } = useApp();
	const [opening, setOpening] = useState(false);
	const path = `/${kind === 'tv' ? 'show' : 'movie'}/${imdbId}`;
	const open = async () => {
		setOpening(true);
		try {
			await Linking.openURL(await dmmPageUrl(path, await browserState()));
		} catch (error) {
			Alert.alert('Could not open DMM', error instanceof Error ? error.message : String(error));
		} finally {
			setOpening(false);
		}
	};
	if (Platform.isTV) {
		return (
			<View style={{ width: 200, alignItems: 'center', gap: 6 }}>
				<QrCode value={`${DMM_ORIGIN}${path}`} size={160} />
				<Text style={{ color: theme.muted, fontSize: 12.5, textAlign: 'center' }}>Scan to open it on DMM with your phone; what you add there shows up here.</Text>
			</View>
		);
	}
	return (
		<View style={[styles.detailSection, { gap: 10 }]}>
			<Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 19 }}>Not in your library. Its releases are on DMM: add one there and it shows up here.</Text>
			<Pressable accessibilityRole="link" accessibilityLabel="Open on DMM" onPress={() => void open()} disabled={opening} style={[styles.primaryButton, { backgroundColor: theme.accent, alignSelf: 'flex-start', opacity: opening ? 0.6 : 1 }]}>
				<Text style={[styles.primaryButtonText, { color: theme.onAccent }]}>{opening ? 'Opening…' : 'Open on DMM'}</Text>
			</Pressable>
		</View>
	);
}
