import { OFFICIAL_DMM_ORIGIN } from './tvLink';

/** DMM web's links out, from its Settings and its library footer. */
export const DISCORD_URL = 'https://discord.com/invite/7u4YjMThXP';
export const REDDIT_URL = 'https://www.reddit.com/r/debridmediamanager/';

/** DMM web's home page: the add-ons that put DMM on other sites' pages. */
export const BROWSER_EXTENSIONS: readonly [browser: string, url: string][] = [
	['Chrome', 'https://chromewebstore.google.com/detail/Debrid%20Media%20Manager/oeojlegjfhgefhnbjdnaebgdfkbipghm'],
	['Firefox', 'https://addons.mozilla.org/en-US/firefox/addon/debrid-media-manager/'],
	['Userscript', 'https://greasyfork.org/en/scripts/463268-debrid-media-manager'],
];
export const API_DOCS_URL = `${OFFICIAL_DMM_ORIGIN}/api-docs`;
export const COPYRIGHT_URL = `${OFFICIAL_DMM_ORIGIN}/copyright`;

export const SPEED_TESTS: readonly [service: string, url: string][] = [
	['Real-Debrid', 'https://real-debrid.com/speedtest'],
	['AllDebrid', 'https://alldebrid.com/speedtest'],
	['TorBox', 'https://speedtest.torbox.app/'],
];

/** A TV has no browser, and a code scanned with a phone would measure the phone. */
export const speedTests = (tv: boolean): typeof SPEED_TESTS => (tv ? [] : SPEED_TESTS);
