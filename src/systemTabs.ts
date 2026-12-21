import { createNativeBottomTabNavigator } from '@react-navigation/bottom-tabs/unstable';
import { Platform } from 'react-native';
import type { MainTabParamList } from './navigation';
import { usesSystemTabs } from './layout';

/**
 * An iPhone gets iOS's own tab bar, which places itself: under the pages, and on an iPhone Duo in the strip it keeps
 * down one edge for the camera and status bar, where holding it names the tabs and a slide picks one. It is Liquid Glass
 * wherever iOS draws that. Not an iPad, where iOS floats it over the top of the page, on our headers: it keeps the rail.
 */
export const SYSTEM_TABS = usesSystemTabs(Platform.OS, Platform.OS === 'ios' ? Platform.constants.interfaceIdiom : undefined);

/** Made only where it is used: elsewhere (the web preview) creating it throws. */
export const SystemTabs = SYSTEM_TABS ? createNativeBottomTabNavigator<MainTabParamList>() : null;

/** SF Symbols for it: selected, then not. */
export const SYSTEM_TAB_ICONS = {
	Home: ['house.fill', 'house'],
	Library: ['books.vertical.fill', 'books.vertical'],
	Search: ['magnifyingglass', 'magnifyingglass'],
	Accounts: ['person.badge.key.fill', 'person.badge.key'],
	Settings: ['gearshape.fill', 'gearshape'],
} as const;
