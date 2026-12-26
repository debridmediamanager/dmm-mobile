import { expect, it } from 'vitest';
import { speedTests } from './toolLinks';

it("offers DMM web's three speed tests, and none on a TV, where they would measure the phone", () => {
	expect(speedTests(false).map(([service, url]) => [service, new URL(url).hostname])).toEqual([['Real-Debrid', 'real-debrid.com'], ['AllDebrid', 'alldebrid.com'], ['TorBox', 'speedtest.torbox.app']]);
	expect(speedTests(true)).toEqual([]);
});
