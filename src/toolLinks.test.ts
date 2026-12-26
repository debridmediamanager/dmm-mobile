import { expect, it } from 'vitest';
import { DISCORD_URL, REDDIT_URL, speedTests } from './toolLinks';

it("offers DMM web's three speed tests, and none on a TV, where they would measure the phone", () => {
	expect(speedTests(false).map(([service, url]) => [service, new URL(url).hostname])).toEqual([['Real-Debrid', 'real-debrid.com'], ['AllDebrid', 'alldebrid.com'], ['TorBox', 'speedtest.torbox.app']]);
	expect(speedTests(true)).toEqual([]);
});

it('links the community where DMM web does', () => {
	expect([DISCORD_URL, REDDIT_URL].map((url) => new URL(url).hostname)).toEqual(['discord.com', 'www.reddit.com']);
});
