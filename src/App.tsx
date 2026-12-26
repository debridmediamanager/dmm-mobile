import { NavigationContainer, DarkTheme as NavigationDarkTheme, DefaultTheme as NavigationDefaultTheme, useNavigationState } from '@react-navigation/native';
import { BottomTabBar, createBottomTabNavigator, type BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaFrameContext, SafeAreaInsetsContext, SafeAreaProvider, useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Freeze } from 'react-freeze';
import { AppProvider, useApp } from './AppContext';
import type { MainTabParamList, RootStackParamList } from './navigation';
import { AccountsScreen } from './screens/AccountsScreen';
import { discovery } from './screens/discovery';
import { CalendarScreen } from './screens/CalendarScreen';
import { DetailScreen } from './screens/DetailScreen';
import { HomeScreen } from './screens/HomeScreen';
import { TitleScreen } from './screens/TitleScreen';
import { PlayerScreen } from './screens/PlayerScreen';
import { PLAYER_SCREEN } from './player';
import { LibraryScreen } from './screens/LibraryScreen';
import { ListScreen, ListsScreen } from './screens/ListsScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { useAppTheme } from './theme';
import { useEffect, type ReactNode } from 'react';
import { I18nManager, Linking, Platform, ScrollView, StyleSheet, Text, TVFocusGuideView, View } from 'react-native';
import { Icon, Pressable, RailSideContext, TvScale, useLayout, type IconName } from './ui';
import type { LibrarySession } from './session';
import { PROVIDERS } from './model';
import { parseIncomingLink } from './share';
import { fetchFixesOnStart } from './updates';
import { freezesTab, railInsets, railSide, scrollsRail, SYSTEM_TAB_OPTIONS } from './layout';
import { SYSTEM_TAB_ICONS, SystemTabs } from './systemTabs';

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tabs = createBottomTabNavigator<MainTabParamList>();
const TAB_ICONS: Record<keyof MainTabParamList, [IconName, IconName]> = {
	Home: ['home', 'home-outline'],
	Library: ['bookshelf', 'bookshelf'],
	Search: ['magnify', 'magnify'],
	Accounts: ['account-key', 'account-key-outline'],
	Settings: ['cog', 'cog-outline'],
};

/**
 * A page on iOS's own tab bar. Its pages run under the bar, which the app's safe area leaves out, so a list's last row
 * sat behind it: a provider of its own puts the bar into the page's insets (Screen pads by them). Sheets and other hooks
 * keep the window's insets, since a sheet covers the bar. Like the app tabs' freezeOnBlur, a page whose tab is not
 * selected stops rendering until it is back, so a big library is not regrouped behind Home (freezesTab).
 */
function SystemTabPage({ routeKey, children }: { routeKey: string; children: ReactNode }) {
	const insets = useSafeAreaInsets();
	const frame = useSafeAreaFrame();
	const frozen = useNavigationState((tabs) => freezesTab(tabs, routeKey));
	return (
		<Freeze freeze={frozen}>
			<SafeAreaProvider>
				<SafeAreaInsetsContext.Provider value={insets}>
					<SafeAreaFrameContext.Provider value={frame}>{children}</SafeAreaFrameContext.Provider>
				</SafeAreaInsetsContext.Provider>
			</SafeAreaProvider>
		</Freeze>
	);
}

/**
 * The rail in a ScrollView (scrollsRail): it still fills a tall window and scrolls in a short one. The status and
 * navigation bars stay outside what scrolls, so the items never pass under them; the frame draws the rail's colour and
 * edge there and the bar's own edge is off (tabBarStyle), or the two would draw side by side.
 */
function ScrollingRail({ insets, ...props }: BottomTabBarProps) {
	const theme = useAppTheme();
	return (
		<View style={{ backgroundColor: theme.surface, borderEndWidth: StyleSheet.hairlineWidth, borderColor: theme.border, paddingTop: insets.top, paddingBottom: insets.bottom }}>
			{/* A rail that fits stays still instead of rubber-banding on iOS; with the keyboard up, a tab opens on the first tap. */}
			<ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }} contentInsetAdjustmentBehavior="never" alwaysBounceVertical={false} showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
				<BottomTabBar {...props} insets={railInsets(insets, I18nManager.isRTL)} />
			</ScrollView>
		</View>
	);
}

function MainTabs({ navigation }: NativeStackScreenProps<RootStackParamList, 'Main'>) {
	const theme = useAppTheme();
	const { wide, tv } = useLayout();
	// A magnet or .torrent opened from another app goes to Library's Add, which may not be mounted yet: Home comes first.
	useEffect(() => {
		const open = (url: string | null | undefined) => {
			const list = discovery?.parseHashlistLink(url);
			if (list) return navigation.navigate('Hashlist', list);
			const link = parseIncomingLink(url);
			if (link) navigation.navigate('Main', { screen: 'Library', params: { incoming: link.kind === 'magnet' ? { text: link.magnet } : { text: '', file: { uri: link.uri, name: link.name } } } });
		};
		void Linking.getInitialURL().then(open);
		const subscription = Linking.addEventListener('url', (event) => open(event.url));
		return () => subscription.remove();
	}, [navigation]);
	if (SystemTabs) {
		return (
			<SystemTabs.Navigator screenLayout={({ route, children }) => <SystemTabPage routeKey={route.key}>{children}</SystemTabPage>} screenOptions={({ route }) => ({ ...SYSTEM_TAB_OPTIONS, tabBarIcon: ({ focused }) => ({ type: 'sfSymbol', name: SYSTEM_TAB_ICONS[route.name][focused ? 0 : 1] }), tabBarActiveTintColor: theme.accent })}>
				<SystemTabs.Screen name="Home" component={HomeScreen} />
				<SystemTabs.Screen name="Library" component={LibraryScreen} />
				<SystemTabs.Screen name="Accounts" component={AccountsScreen} />
				<SystemTabs.Screen name="Settings" component={SettingsScreen} />
			</SystemTabs.Navigator>
		);
	}
	return (
		// Pages beside the rail leave its side to it. A context, so a window crossing the breakpoint keeps its pages.
		<RailSideContext.Provider value={railSide(wide, I18nManager.isRTL)}>
		<Tabs.Navigator
			// Apple TV's 80-point side safe area, drawn twice over by TvScale, would make the rail three times its width.
			safeAreaInsets={tv ? { left: 0 } : undefined}
			// The slim rail's buttons end a third of the way down, and Apple TV moves Left only into what lies level with the focus:
			// a guide the rail's full height takes Left from any row to the tab last focused there.
			// It is drawn over the pages for the focused tab's name. A zIndex would also move it after them in Android's view
			// order, and the first key press (nothing focused yet) would then go to the page instead of the rail.
			tabBar={tv ? (props) => <TVFocusGuideView autoFocus style={Platform.OS === 'android' ? { elevation: 1 } : { zIndex: 1 }}><BottomTabBar {...props} /></TVFocusGuideView> : scrollsRail(wide, tv, Platform.OS) ? (props) => <ScrollingRail {...props} /> : undefined}
			screenOptions={({ route }) => ({
				headerShown: false,
				// Tablets and TVs get a rail on the left: a remote reaches it with one press left from anywhere, not past the whole list.
				tabBarPosition: wide ? 'left' : 'bottom',
				tabBarVariant: wide ? 'material' : 'uikit',
				tabBarLabelPosition: wide ? 'below-icon' : undefined,
				// The app's button: an inset focus outline for remotes instead of Android's full-rail ripple.
				tabBarButton: ({ href: _href, android_ripple: _ripple, hoverEffect: _hover, pressOpacity: _opacity, ref: _ref, children, ...props }) => (
					<Pressable {...(props as React.ComponentProps<typeof Pressable>)}>
						{({ focused }) => (
							<>
								{children}
								{tv && focused ? (
									// Past the 40-dp button (20-dp icon in react-navigation's 10-dp padding) and the rail's edge; a percentage would be
									// taken of the button's inner width.
									<View style={{ position: 'absolute', left: 48, top: 0, bottom: 0, width: 160, justifyContent: 'center', alignItems: 'flex-start' }}>
										<View style={{ borderRadius: 16, paddingHorizontal: 12, paddingVertical: 5, backgroundColor: theme.focus }}>
											<Text style={{ color: theme.background, fontSize: 15, fontWeight: '600' }}>{route.name}</Text>
										</View>
									</View>
								) : null}
							</>
						)}
					</Pressable>
				),
				tabBarIcon: ({ focused, color, size }) => <Icon name={TAB_ICONS[route.name][focused ? 0 : 1]} size={size} color={color} />,
				tabBarActiveTintColor: theme.accent,
				tabBarInactiveTintColor: theme.muted,
				tabBarStyle: [{ backgroundColor: theme.surface, borderTopColor: theme.border, borderRightColor: theme.border }, tv && { flex: 1, paddingStart: 2, paddingEnd: 2 }, scrollsRail(wide, tv, Platform.OS) && { flexGrow: 1, borderLeftWidth: 0, borderRightWidth: 0 }],
				// TVs get a slim icon rail; the focused tab's name shows beside it, over the page, so the page never shifts.
				...(tv && {
					tabBarShowLabel: false,
					tabBarIconSize: 20,
					tabBarItemStyle: { overflow: 'visible' },
					// Without a label Android has no name to read; iOS already says "Home, tab, 1 of 4".
					tabBarAccessibilityLabel: Platform.OS === 'android' ? route.name : undefined,
				}),
				freezeOnBlur: true,
			})}
		>
			<Tabs.Screen name="Home" component={HomeScreen} options={{ tabBarLabel: 'Home' }} />
			<Tabs.Screen name="Library" component={LibraryScreen} options={{ tabBarLabel: 'Library' }} />
			{/* Its results open in the browser: not on a TV, which has none, nor on Apple's platforms (dmmPages.ts). */}
			{!discovery?.SearchScreen ? null : <Tabs.Screen name="Search" component={discovery.SearchScreen} options={{ tabBarLabel: 'Search' }} />}
			<Tabs.Screen name="Accounts" component={AccountsScreen} options={{ tabBarLabel: 'Accounts' }} />
			<Tabs.Screen name="Settings" component={SettingsScreen} options={{ tabBarLabel: 'Settings' }} />
		</Tabs.Navigator>
		</RailSideContext.Provider>
	);
}

export function AppNavigation() {
	const theme = useAppTheme();
	const { ready, startupError, snapshot } = useApp();
	// Sign-in comes first, with a debrid login or, on Android, the DMM API key or Easynews alone (a guest); a storage error stays on the tabs so its Retry banner is reachable.
	const needsSignIn = ready && !startupError && !snapshot.guest && !PROVIDERS.some((provider) => snapshot.connected[provider]);
	useEffect(() => {
		if (needsSignIn) void discovery?.forgetCast().catch(() => undefined);
	}, [needsSignIn]);
	const navigationTheme = theme.dark ? NavigationDarkTheme : NavigationDefaultTheme;
	return (
		<TvScale>
		<NavigationContainer
			theme={{
				...navigationTheme,
				colors: { ...navigationTheme.colors, background: theme.background, card: theme.surface, text: theme.text, border: theme.border, primary: theme.accent },
			}}
		>
			<Stack.Navigator screenOptions={{ contentStyle: { backgroundColor: theme.background }, headerStyle: { backgroundColor: theme.surface }, headerTintColor: theme.text, headerShadowVisible: false }}>
				{needsSignIn ? (
					<Stack.Screen name="SignIn" component={AccountsScreen} options={{ headerShown: false }} />
				) : (
					<>
						{/* Its title is the back button's label on iOS pages opened from Home or the library. */}
						<Stack.Screen name="Main" component={MainTabs} options={{ headerShown: false, title: 'Back' }} />
						{/* TVs go back with the remote; the native header would also be drawn twice its size by the Apple TV scale. */}
						<Stack.Screen name="Detail" component={DetailScreen} options={{ title: 'Library item', headerShown: !Platform.isTV }} />
						<Stack.Screen name="Title" component={TitleScreen} options={{ title: '', headerShown: !Platform.isTV }} />
						<Stack.Screen name="Lists" component={ListsScreen} options={{ title: 'Lists', headerShown: !Platform.isTV }} />
						<Stack.Screen name="List" component={ListScreen} options={{ title: '', headerShown: !Platform.isTV }} />
						{discovery ? <Stack.Screen name="Browse" component={discovery.BrowseScreen} options={({ route }) => ({ title: route.params.kind === 'movies' ? 'Movies' : 'Shows', headerShown: !Platform.isTV })} /> : null}
						{discovery ? <Stack.Screen name="Explore" component={discovery.ExploreScreen} options={{ title: 'Browse', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="Shelves" component={discovery.ShelvesScreen} options={({ route }) => ({ title: route.params.title, headerShown: !Platform.isTV })} /> : null}
						{discovery ? <Stack.Screen name="Anime" component={discovery.AnimeScreen} options={{ title: 'Anime', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="Releases" component={discovery.ReleasesScreen} options={({ route }) => ({ title: route.params.title, headerShown: !Platform.isTV })} /> : null}
						{discovery ? <Stack.Screen name="Hashlists" component={discovery.HashlistsScreen} options={{ title: 'Hash lists', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="Hashlist" component={discovery.HashlistScreen} options={{ title: 'Hash list', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="Books" component={discovery.BooksScreen} options={{ title: 'Books', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="Music" component={discovery.MusicScreen} options={{ title: 'Music', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="Prefs" component={discovery.PrefsScreen} options={{ title: 'Search and results', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="Transfers" component={discovery.TransfersScreen} options={{ title: 'Transfers', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="Requests" component={discovery.RequestsScreen} options={{ title: 'Requests', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="Wanted" component={discovery.WantedScreen} options={{ title: 'Wanted', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="WantedLists" component={discovery.WantedListsScreen} options={{ title: 'Followed lists', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="WantedHistory" component={discovery.WantedHistoryScreen} options={({ route }) => ({ title: route.params.title, headerShown: !Platform.isTV })} /> : null}
						{discovery ? <Stack.Screen name="Schedule" component={discovery.ScheduleScreen} options={{ title: 'All shows', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="OtherList" component={discovery.OtherListScreen} options={{ title: '', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="Tools" component={discovery.ToolsScreen} options={{ title: 'Tools', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="Cast" component={discovery.CastScreen} options={{ title: 'DMM Cast', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="CastLinks" component={discovery.CastLinksScreen} options={{ title: 'Cast links', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="ConnectApps" component={discovery.ConnectScreen} options={{ title: 'Connect other apps', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="LinkDevice" component={discovery.LinkDeviceScreen} options={({ route }) => ({ title: route.params.kind === 'tv' ? 'Link a TV' : 'Link Kodi', headerShown: !Platform.isTV })} /> : null}
						{discovery ? <Stack.Screen name="CleanNzb" component={discovery.CleanNzbScreen} options={{ title: 'Clean an NZB', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="Copyright" component={discovery.CopyrightScreen} options={{ title: 'Copyright notice', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="ChooseSetup" component={discovery.ChooseSetupScreen} options={{ title: 'Choose your setup', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="ComposeSetup" component={discovery.ComposeScreen} options={{ title: 'zurg with rex or Plex', headerShown: !Platform.isTV }} /> : null}
						{discovery ? <Stack.Screen name="ServiceStatus" component={discovery.StatusScreen} options={({ route }) => ({ title: route.params.service === 'rd' ? 'Real-Debrid status' : 'TorBox status', headerShown: !Platform.isTV })} /> : null}
						<Stack.Screen name="Calendar" component={CalendarScreen} options={{ title: 'Calendar', headerShown: !Platform.isTV }} />
						<Stack.Screen name="Player" component={PlayerScreen} options={PLAYER_SCREEN} />
					</>
				)}
			</Stack.Navigator>
			<StatusBar style={theme.dark ? 'light' : 'dark'} />
			{discovery ? <discovery.MusicHost /> : null}
		</NavigationContainer>
		</TvScale>
	);
}

export default function App(props: { session?: LibrarySession; [key: string]: unknown } = {}) {
	useEffect(() => void fetchFixesOnStart(), []);
	return <SafeAreaProvider><AppProvider session={props.session}><AppNavigation /></AppProvider></SafeAreaProvider>;
}
