import { describe, expect, it } from 'vitest';
import { freezesTab, isPhonePlayer, isWide, keepsSideInsets, screenCornerAdaptation, sheetSideInsets, SYSTEM_TAB_OPTIONS, usesSystemTabs, WIDE } from './layout';

describe('tablet layout breakpoint', () => {
	it('keeps every phone in portrait on the phone layout', () => {
		// iPhone SE, a 360-dp Android phone, iPhone 17 Pro Max, the folded iPhone Duo (466 points) and the widest Android phones.
		for (const width of [320, 360, 375, 412, 440, 466, 599]) expect(isWide(width, false)).toBe(false);
	});

	it('gives the unfolded iPhone Duo, 600-dp Android tablets and every TV the tablet layout', () => {
		expect(WIDE).toBe(600);
		for (const width of [600, 669, 700, 744, 1024]) expect(isWide(width, false)).toBe(true);
		expect(isWide(540, true)).toBe(true);
	});

	it('keeps the player on its phone layout below 600 on the short side, as before', () => {
		expect(isPhonePlayer(874, 402, false)).toBe(true);
		expect(isPhonePlayer(951, 669, false)).toBe(false);
		expect(isPhonePlayer(960, 540, true)).toBe(false);
	});
});

describe("iOS's own tab bar", () => {
	it('is for an iPhone only', () => {
		expect(usesSystemTabs('ios', 'phone')).toBe(true);
	});

	it('leaves iPad, Apple TV, Mac, Vision Pro, Android, Android TV and the web on the app tabs', () => {
		for (const idiom of ['pad', 'tv', 'mac', 'vision', 'carplay', undefined]) expect(usesSystemTabs('ios', idiom)).toBe(false);
		expect(usesSystemTabs('android', undefined)).toBe(false);
		expect(usesSystemTabs('web', undefined)).toBe(false);
	});

	// A first follow-up froze a tab on blur, which a stack page also causes: a swipe back from Sintel's page showed a
	// blank Library behind it in the iPhone simulator.
	it('freezes only tabs that are not selected, not the one under a stack page', () => {
		const tabs = { index: 1, routes: [{ key: 'Home-1' }, { key: 'Library-2' }, { key: 'Accounts-3' }] };
		expect(freezesTab(tabs, 'Library-2')).toBe(false);
		expect(freezesTab(tabs, 'Home-1')).toBe(true);
		expect(freezesTab(tabs, 'Accounts-3')).toBe(true);
	});

	// The native tab navigator renders every tab at launch by default; the app's tabs never did.
	it('renders a tab on its first visit, as the app tabs do', () => {
		expect(SYSTEM_TAB_OPTIONS.lazy).toBe(true);
		expect(SYSTEM_TAB_OPTIONS.headerShown).toBe(false);
	});
});

describe('room above a page', () => {
	it("follows the display's round corners on iOS, where an iPhone Duo on its side reserves nothing at the top", () => {
		expect(screenCornerAdaptation('ios')).toBe('vertical');
	});

	// PR #1 gave every page 20 dp at the top on every platform. Android TV and the web report no top inset, so their
	// pages moved down; Android phones and tablets always report the status bar, so only they were unaffected.
	it('adds nothing on Android, Android TV or the web', () => {
		expect(screenCornerAdaptation('android')).toBeUndefined();
		expect(screenCornerAdaptation('web')).toBeUndefined();
	});
});

describe('side insets', () => {
	it("keep a landscape iPhone's camera and a folded iPhone Duo's strip clear", () => {
		expect(keepsSideInsets('ios', false)).toBe(true);
		expect(sheetSideInsets({ left: 62, right: 62 }, 'ios', false)).toEqual({ left: 62, right: 62 });
	});

	// Apple TV reports 80-point side insets, which its 2x scale would draw twice; its sheets kept 24 points before PR #1.
	it('stay off on a TV', () => {
		expect(keepsSideInsets('ios', true)).toBe(false);
		expect(sheetSideInsets({ left: 80, right: 80 }, 'ios', true)).toEqual({ left: 0, right: 0 });
		expect(sheetSideInsets({ left: 0, right: 0 }, 'android', true)).toEqual({ left: 0, right: 0 });
	});

	// On the Android 16 emulator in landscape, PR #1 moved Home 128 px right of the rail, which had already cleared the
	// 128 px cutout: Android's safe area views take the window's insets wherever they sit.
	it('stay off on Android and the web', () => {
		expect(keepsSideInsets('android', false)).toBe(false);
		expect(keepsSideInsets('web', false)).toBe(false);
		expect(sheetSideInsets({ left: 128, right: 128 }, 'android', false)).toEqual({ left: 0, right: 0 });
	});
});
