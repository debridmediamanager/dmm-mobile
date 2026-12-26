import { afterEach, describe, expect, it, vi } from 'vitest';
import { sanitizeNzb } from './web/utils/nzbSanitize';

// The module is DMM web's; this holds only what the app relies on: that it runs on Hermes, which has no DOMParser.
const NZB = `<?xml version="1.0" encoding="utf-8"?>
<!-- downloaded by user 12345 -->
<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb">
<head><meta type="password">secret</meta><meta type="x-user">12345</meta></head>
<file poster="someone &lt;a@b.c&gt;" date="1700000000" subject="[1/1] - &quot;Sintel.mkv&quot; yEnc (1/2)">
<groups><group>alt.binaries.test</group></groups>
<segments><segment bytes="700000" number="1">one@news.example</segment><segment bytes="700000" number="2">two@news.example</segment></segments>
</file></nzb>`;

afterEach(() => vi.unstubAllGlobals());
describe('cleaning an NZB without a DOMParser', () => {
	it('drops what names the downloader and keeps the release', () => {
		vi.stubGlobal('DOMParser', undefined);
		vi.stubGlobal('document', undefined);
		const cleaned = sanitizeNzb(NZB, { keepPassword: true });
		expect(cleaned).toMatchObject({ files: 1, segments: 2 });
		expect(cleaned.xml).not.toContain('12345');
		expect(cleaned.xml).toContain('two@news.example');
		expect(cleaned.xml).toContain('secret');
		expect(sanitizeNzb(NZB, { keepPassword: false }).xml).not.toContain('secret');
	});
	it('refuses what is no NZB', () => {
		expect(() => sanitizeNzb('<html></html>')).toThrow();
	});
});
