/** A window this wide lays out as a tablet: 600 is where a phone ends on both platforms, and an unfolded iPhone Duo is 669 across. */
export const WIDE = 600;

/** Wide is a tablet, an unfolded iPhone Duo or a TV: sheets float in the middle and forms keep a readable width. */
export function isWide(width: number, tv: boolean): boolean {
	return tv || width >= WIDE;
}

/** The player's phone layout: a window under WIDE on its short side, on anything but a TV. */
export function isPhonePlayer(width: number, height: number, tv: boolean): boolean {
	return !tv && Math.min(width, height) < WIDE;
}

/**
 * iOS's own tab bar, on an iPhone only (UIKit's phone idiom): on an iPad iOS floats it over the top of the page, on our
 * headers, so it keeps the rail; Apple TV, a Mac or Vision Pro running the iPad app, Android and the web keep the app's tabs.
 */
export function usesSystemTabs(os: string, idiom: string | undefined): boolean {
	return os === 'ios' && idiom === 'phone';
}

/**
 * Options every tab takes on iOS's own tab bar. Its tabs render at launch unless lazy, where the app's tabs waited
 * for their first visit: Library would otherwise build its whole grid behind Home on every start.
 */
export const SYSTEM_TAB_OPTIONS = { headerShown: false, lazy: true } as const;

/**
 * Whether a page on iOS's own tab bar stops rendering: only when another tab is selected, as the app tabs' freezeOnBlur
 * did. Not when a stack page covers it, since a swipe back from that page shows the tab behind it while it moves.
 */
export function freezesTab(tabs: { index: number; routes: readonly { key: string }[] }, key: string): boolean {
	return tabs.routes[tabs.index]?.key !== key;
}

/**
 * Which display corners a page's safe area follows: on iOS the top and bottom grow where the round corners reach past
 * the regular safe area, which an iPhone Duo on its side (no inset at the top) needs and an upright iPhone already has.
 * Android keeps its plain insets: it always reports its status bar, and Android TV and the web report nothing.
 */
export function screenCornerAdaptation(os: string): 'vertical' | undefined {
	return os === 'ios' ? 'vertical' : undefined;
}

/**
 * Whether pages and sheets keep the side insets clear: a landscape iPhone's camera, a folded iPhone Duo's status bar
 * strip, and an Android phone's cutout and its 3-button navigation bar, which sits on a side in landscape. Not on a TV,
 * whose overscan insets the Apple TV scale would draw twice over, nor on the web, which has no bars.
 */
export function keepsSideInsets(os: string, tv: boolean): boolean {
	return (os === 'ios' || os === 'android') && !tv;
}

/** Which side of the window the rail is on: the left, or the right in a right-to-left layout. None on the bottom tabs. */
export type RailSide = 'left' | 'right' | undefined;

export function railSide(wide: boolean, rtl: boolean): RailSide {
	return wide ? (rtl ? 'right' : 'left') : undefined;
}

type SideInsets = { left: number; right: number };

/**
 * Physical insets as the start and end padding a layout draws from: a right-to-left layout puts its start on the right,
 * so the bar on the right stays on the right. Safe area views turn their left edge into the start in a right-to-left
 * layout but keep the left inset's value, which put the navigation bar's inset on the far side; Android pages and all
 * sheets pad by these instead.
 */
function logicalSides(left: number, right: number, rtl: boolean): { start: number; end: number } {
	return rtl ? { start: right, end: left } : { start: left, end: right };
}

/** The side insets a sheet's backdrop keeps clear (keepsSideInsets): a sheet is a window of its own, so the window's. */
export function sheetSideInsets(insets: SideInsets, os: string, tv: boolean, rtl: boolean): { start: number; end: number } {
	return keepsSideInsets(os, tv) ? logicalSides(insets.left, insets.right, rtl) : { start: 0, end: 0 };
}

/**
 * Whether a page's safe area view keeps the side insets itself, as on main: on iPhone and iPad, where pages beside the
 * rail (iPad) have no side insets and iOS's own tab bar keeps a page provider of its own (iPhone, an iPhone Duo's strip).
 * Android pads them from the window's insets instead (pageSideInsets).
 */
export function nativeSideInsets(os: string, tv: boolean): boolean {
	return os === 'ios' && !tv;
}

/**
 * The side insets an Android page keeps clear (keepsSideInsets), except on the rail's side, which the rail already
 * clears: the insets are the window's wherever the page sits, and a page beside the rail took the cutout a second time.
 */
export function pageSideInsets(insets: SideInsets, os: string, tv: boolean, rail: RailSide, rtl: boolean): { start: number; end: number } {
	if (!keepsSideInsets(os, tv) || nativeSideInsets(os, tv)) return { start: 0, end: 0 };
	return logicalSides(rail === 'left' ? 0 : insets.left, rail === 'right' ? 0 : insets.right, rtl);
}

/**
 * The rail scrolls on Android phones and tablets: a short wide window, such as a landscape phone at 360 dp or a 640×280
 * split or freeform window, has less height than its five items, and the last ones fell off its end. Not on a TV, whose
 * slim icon rail always fits and whose remote moves focus along it, nor on iPad, whose windows stay taller than its four
 * items and where a scroll view would move the tabs after the page in VoiceOver's order.
 */
export function scrollsRail(wide: boolean, tv: boolean, os: string): boolean {
	return wide && !tv && os === 'android';
}

/**
 * The insets the rail itself pads by inside its scroll (scrollsRail): the status and navigation bars stay outside what
 * scrolls. react-navigation pads a left rail's start by the left inset, but a right-to-left layout draws that rail on
 * the right, where the right inset is.
 */
export function railInsets<T extends { top: number; bottom: number } & SideInsets>(insets: T, rtl: boolean): T {
	return { ...insets, top: 0, bottom: 0, left: rtl ? insets.right : insets.left, right: rtl ? insets.left : insets.right };
}
