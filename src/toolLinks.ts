/** DMM web's links out, from its Settings and its library footer. */
export const DISCORD_URL = 'https://discord.com/invite/7u4YjMThXP';
export const REDDIT_URL = 'https://www.reddit.com/r/debridmediamanager/';

export const SPEED_TESTS: readonly [service: string, url: string][] = [
	['Real-Debrid', 'https://real-debrid.com/speedtest'],
	['AllDebrid', 'https://alldebrid.com/speedtest'],
	['TorBox', 'https://speedtest.torbox.app/'],
];

/** A TV has no browser, and a code scanned with a phone would measure the phone. */
export const speedTests = (tv: boolean): typeof SPEED_TESTS => (tv ? [] : SPEED_TESTS);
