import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LibrarySession } from './session';
import { DEMO_KEY } from './demo';
import { SettingsScreen } from './screens/SettingsScreen';

// Apple TV and Android TV scroll only to what the remote can focus. Build 9's simulator run (2026-12-22) found the
// last focusable control in Settings was "Add to": the Version, Privacy policy and Help and support rows sat below the
// screen and could not be reached. Each page row needs a control on TV for focus to land on.
const { renderToStaticMarkup } = require('react-dom/server') as { renderToStaticMarkup(element: ReactNode): string };
const context = vi.hoisted(() => ({ value: {} }));
vi.mock('./AppContext', () => ({ useApp: () => context.value }));
vi.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined }));
vi.mock('./screens/UpdateRows', () => ({ UpdateRows: ({ row }: { row: (title: string, detail: string, control: ReactNode) => ReactNode }) => row('Version 1.3.0', 'Updates come from the App Store.', null) }));
vi.mock('./screens/discovery', () => ({ discovery: null }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({}) }));
vi.mock('./alerts', () => ({ alertsSupported: false }));
vi.mock('./theme', () => ({ useAppTheme: () => ({}) }));
vi.mock('./player', () => ({ playersForPlatform: () => [{ id: 'builtin', label: 'Built-in' }] }));
vi.mock('./ui', () => ({
	Screen: 'main',
	styles: {},
	useLayout: () => ({}),
	DropdownChip: () => null,
	QrCode: ({ value }: { value: string }) => `[qr ${value}]`,
	FilterButton: ({ label, accessibilityLabel }: { label: string; accessibilityLabel?: string }) => `[focusable ${accessibilityLabel ?? label}]`,
	Pressable: ({ accessibilityLabel }: { accessibilityLabel: string }) => `[focusable ${accessibilityLabel}]`,
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios', isTV: true }, ScrollView: ({ children }: { children: ReactNode }) => children, Text: 'span', View: 'div' }));

describe('Settings on a TV', () => {
	it('gives Privacy policy and Help and support something the remote can focus, below the Version row', async () => {
		const session = new LibrarySession();
		await session.connect('tb', DEMO_KEY);
		context.value = { snapshot: session.snapshot(), trakt: { account: session.trakt }, simkl: { account: session.simkl }, trackersAvailable: false };
		const html = renderToStaticMarkup(createElement(SettingsScreen));
		const version = html.indexOf('Version 1.3.0');
		const privacy = html.indexOf('Privacy policy');
		const support = html.indexOf('Help and support');
		expect(version).toBeGreaterThan(-1);
		expect(privacy).toBeGreaterThan(version);
		const focusables = [...html.matchAll(/\[focusable ([^\]]+)\]/g)].map((match) => ({ label: match[1], at: match.index ?? 0 }));
		expect(focusables.some(({ at }) => at > privacy && at < support)).toBe(true);
		expect(focusables.some(({ at }) => at > support)).toBe(true);
		expect(html).toContain('debridmediamanager.com/privacy');
		expect(focusables.map(({ label }) => label)).toEqual(expect.arrayContaining(['Show Privacy policy QR code', 'Show Help and support QR code']));
	});
});
