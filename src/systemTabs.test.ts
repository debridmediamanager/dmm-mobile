import { describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ OS: 'web', constants: {} as Record<string, unknown> }));
vi.mock('react-native', () => ({ Platform: platform }));

describe("iOS's own tab bar module", () => {
	// PR #1 created the native tab navigator at import on every platform; outside iOS and Android that call throws, so
	// the web preview (npm run export:web, the inventory's fixture QA) stopped at startup.
	it('loads on the web without creating the navigator', async () => {
		vi.resetModules();
		platform.OS = 'web';
		const tabs = await import('./systemTabs');
		expect(tabs.SYSTEM_TABS).toBe(false);
		expect(tabs.SystemTabs).toBeNull();
	});

	it('is off on Android', async () => {
		vi.resetModules();
		platform.OS = 'android';
		const tabs = await import('./systemTabs');
		expect(tabs.SystemTabs).toBeNull();
	});
});
