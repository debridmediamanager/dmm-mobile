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
 * Whether pages and sheets keep the side insets clear: a landscape iPhone's camera and a folded iPhone Duo's status bar
 * strip. Only on iPhone and iPad. Android's safe area views take the whole window's insets wherever they sit, so a page
 * beside the rail, which already clears the cutout, would get the same gap a second time. Not on a TV either, whose
 * overscan insets the Apple TV scale would draw twice over.
 */
export function keepsSideInsets(os: string, tv: boolean): boolean {
	return os === 'ios' && !tv;
}

/** The side insets a sheet's backdrop keeps clear (keepsSideInsets). */
export function sheetSideInsets(insets: { left: number; right: number }, os: string, tv: boolean): { left: number; right: number } {
	return keepsSideInsets(os, tv) ? { left: insets.left, right: insets.right } : { left: 0, right: 0 };
}
