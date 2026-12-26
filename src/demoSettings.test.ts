import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LibrarySession } from './session';
import { DEMO_KEY } from './demo';
import { SettingsScreen } from './screens/SettingsScreen';

// Render the actual Settings tree with the public demo session. Only native views and
// device services are replaced. No provider account or captured credentials are needed.
const { renderToStaticMarkup } = require('react-dom/server') as { renderToStaticMarkup(element: ReactNode): string };
const context = vi.hoisted(() => ({ value: {} }));
vi.mock('./AppContext', () => ({ useApp: () => context.value }));
vi.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined }));
vi.mock('expo-updates', () => ({ runtimeVersion: null, useUpdates: () => ({ currentlyRunning: {} }) }));
vi.mock('./updates', () => ({ fixesAvailable: () => false }));
vi.mock('./screens/discovery', () => ({ discovery: null }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({}) }));
vi.mock('./alerts', () => ({ alertsSupported: false }));
vi.mock('./theme', () => ({ useAppTheme: () => ({}) }));
vi.mock('./player', () => ({ playersForPlatform: () => [{ id: 'builtin', label: 'Built-in' }] }));
vi.mock('./ui', () => ({ Screen: 'main', styles: {}, useLayout: () => ({}), DropdownChip: () => null, Pressable: ({ accessibilityLabel }: { accessibilityLabel: string }) => accessibilityLabel }));
vi.mock('react-native', () => ({ Platform: { OS: 'ios', isTV: false }, ScrollView: ({ children }: { children: ReactNode }) => children, Text: 'span', View: 'div' }));

describe('demo settings', () => {
	it('explains both tracker integrations and local-only settings before a provider is connected', async () => {
		const session = new LibrarySession();
		await session.connect('tb', DEMO_KEY);
		context.value = {
			snapshot: session.snapshot(),
			trakt: session.trakt,
			simkl: session.simkl,
			trackersAvailable: session.titleIdentities().length > 0,
		};
		const html = renderToStaticMarkup(createElement(SettingsScreen));
		expect(html).toContain('Trakt');
		expect(html).toContain('Simkl');
		expect(html).toContain('Accounts');
		expect(html).toContain('This device only');
		expect(html).not.toContain('Always on in the app');
		expect(html).not.toMatch(/Connect (Trakt|Simkl)/);
	});
});
