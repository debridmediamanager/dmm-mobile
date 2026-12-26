import { Platform } from 'react-native';

/**
 * How the app sends a title it does not hold to its DMM page, where releases are found and added to the library:
 * the browser, signed in as the app (Search's handoff), a QR code of the plain page on a TV, or not at all.
 *
 * Apple builds leave the entire discovery module out. Keep the platform check as a fallback
 * for tools that do not resolve .ios.ts files.
 */
export type DmmPageLink = 'browser' | 'qr' | 'none';

export function dmmPageLink(os: string, tv: boolean): DmmPageLink {
	if (os === 'ios') return 'none';
	return tv ? 'qr' : 'browser';
}

/** This device's way to DMM's title pages. */
export const DMM_PAGE_LINK: DmmPageLink = dmmPageLink(Platform.OS, Boolean(Platform.isTV));

/** The Search tab: its films and shows open in the app, so everywhere but Apple's platforms (App Review). */
export const showsSearchTab = (link: DmmPageLink): boolean => link !== 'none';
