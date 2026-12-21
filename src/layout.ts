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
 * The least room above a page's first row: what a display's round corners need where iOS reserves nothing (an iPhone
 * Duo on its side). Android always reports its status bar, and Android TV and the web report nothing, where 20 more
 * would only move their pages down.
 */
export function topClearance(os: string): number {
	return os === 'ios' ? 20 : 0;
}

/**
 * The side insets a sheet's backdrop keeps clear: a landscape iPhone's camera and a folded iPhone Duo's status bar strip.
 * Not on a TV, whose overscan insets the Apple TV scale would draw twice over, and whose sheets keep the room they had.
 */
export function sheetSideInsets(insets: { left: number; right: number }, tv: boolean): { left: number; right: number } {
	return tv ? { left: 0, right: 0 } : { left: insets.left, right: insets.right };
}
