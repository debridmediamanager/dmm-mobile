import { describe, expect, it } from 'vitest';
import { freezesTab, isPhonePlayer, isWide, keepsSideInsets, nativeSideInsets, pageSideInsets, railInsets, railSide, screenCornerAdaptation, scrollsRail, sheetSideInsets, SYSTEM_TAB_OPTIONS, usesSystemTabs, WIDE } from './layout';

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
		expect(sheetSideInsets({ left: 62, right: 62 }, 'ios', false, false)).toEqual({ start: 62, end: 62 });
	});

	// Apple TV reports 80-point side insets, which its 2x scale would draw twice; its sheets kept 24 points before PR #1.
	it('stay off on a TV', () => {
		expect(keepsSideInsets('ios', true)).toBe(false);
		expect(sheetSideInsets({ left: 80, right: 80 }, 'ios', true, false)).toEqual({ start: 0, end: 0 });
		expect(sheetSideInsets({ left: 0, right: 0 }, 'android', true, false)).toEqual({ start: 0, end: 0 });
	});

	// On the Android 16 emulator in landscape with 3-button navigation, pages kept no side insets: Home's Calendar button
	// sat under the navigation bar (2269-2369 px against a bar from 2274 px) and Library's Add was unreachable under it.
	// Turned around (rotation 3) the bar moves left of the rail and the cutout to the right, under the same buttons.
	it("keep an Android phone's 3-button navigation bar and cutout clear in landscape", () => {
		expect(keepsSideInsets('android', false)).toBe(true);
		expect(sheetSideInsets({ left: 0, right: 126 }, 'android', false, false)).toEqual({ start: 0, end: 126 });
	});

	it('stay off on the web, which has no bars', () => {
		expect(keepsSideInsets('web', false)).toBe(false);
		expect(sheetSideInsets({ left: 10, right: 10 }, 'web', false, false)).toEqual({ start: 0, end: 0 });
	});

	// Padding runs from the start, which a right-to-left layout puts on the right: the bar on the right stays on the right.
	it('stay on their own side in a right-to-left layout', () => {
		expect(sheetSideInsets({ left: 0, right: 126 }, 'android', false, true)).toEqual({ start: 126, end: 0 });
		expect(sheetSideInsets({ left: 136, right: 0 }, 'android', false, true)).toEqual({ start: 0, end: 136 });
	});

	// PR #1 first kept the sides on Android everywhere, and Home moved 128 px right of the rail, which had already cleared
	// the 128 px cutout: safe area insets are the window's wherever the page sits.
	it('leave the side next to the rail to the rail', () => {
		expect(pageSideInsets({ left: 136, right: 126 }, 'android', false, 'left', false)).toEqual({ start: 0, end: 126 });
	});

	// In Arabic on the Android 16 emulator, safe area views and a provider of each page's own both put the navigation bar's
	// inset beside the rail, and Home's Calendar and Library's Add stayed under the bar on the other side.
	it('leave the right edge to a right-to-left rail and pad the left from the end', () => {
		expect(railSide(true, true)).toBe('right');
		// Turned to the left (rotation 3): bar on the left, cutout on the right behind the rail.
		expect(pageSideInsets({ left: 126, right: 136 }, 'android', false, 'right', true)).toEqual({ start: 0, end: 126 });
	});

	// The bottom tabs and the stack's pages span the window.
	it('keep both sides without a rail', () => {
		expect(railSide(false, false)).toBeUndefined();
		expect(railSide(true, false)).toBe('left');
		expect(pageSideInsets({ left: 136, right: 126 }, 'android', false, undefined, false)).toEqual({ start: 136, end: 126 });
	});

	// iPhone and iPad keep main's native side edges: an iPhone page sits under a provider of its own (iOS's tab bar), which
	// window insets would not match, and the iPhone Duo's strip was checked that way.
	it('are left to the safe area view on iPhone and iPad', () => {
		expect(nativeSideInsets('ios', false)).toBe(true);
		expect(nativeSideInsets('ios', true)).toBe(false);
		expect(nativeSideInsets('android', false)).toBe(false);
		expect(pageSideInsets({ left: 62, right: 62 }, 'ios', false, undefined, false)).toEqual({ start: 0, end: 0 });
	});

	it('stay off on a TV and the web whatever the rail', () => {
		expect(pageSideInsets({ left: 80, right: 80 }, 'ios', true, 'left', false)).toEqual({ start: 0, end: 0 });
		expect(pageSideInsets({ left: 10, right: 10 }, 'web', false, undefined, false)).toEqual({ start: 0, end: 0 });
	});
});

describe('the rail', () => {
	// At 640×280 dp (a freeform window on the Android 16 emulator) the rail ended at Accounts and Settings was gone, and a
	// 360-dp phone in landscape cut Settings in half: the five items need about 380 dp.
	it('scrolls in a wide window, where it can be taller than the window', () => {
		expect(scrollsRail(true, false, 'android')).toBe(true);
	});

	// In the iPad simulator a scroll view moved the rail's four tabs after the page in VoiceOver's order.
	it('stays still on iPad', () => {
		expect(scrollsRail(true, false, 'ios')).toBe(false);
	});

	it('is not there to scroll on the bottom tabs, and a TV keeps its slim rail that a remote moves along', () => {
		expect(scrollsRail(false, false, 'android')).toBe(false);
		expect(scrollsRail(true, true, 'android')).toBe(false);
	});
});

describe('the rail inside its scroll', () => {
	// The status and navigation bars stay outside the scroll, so the items never pass under them.
	it('pads by the side insets only', () => {
		expect(railInsets({ top: 63, bottom: 126, left: 136, right: 0 }, false)).toEqual({ top: 0, bottom: 0, left: 136, right: 0 });
	});

	// react-navigation pads a left rail's start by insets.left, and a right-to-left layout draws that rail on the right.
	it('clears the right edge where a right-to-left layout draws it', () => {
		expect(railInsets({ top: 63, bottom: 0, left: 0, right: 126 }, true)).toEqual({ top: 0, bottom: 0, left: 126, right: 0 });
	});
});
