import { describe, expect, it } from 'vitest';
import { orderReleases } from './usenetView';
import type { UsenetRelease } from './web/utils/usenetMerge';

const GB = 1024 ** 3;
const row = (title: string, size = 1): UsenetRelease => ({ key: title, title, size: size * GB });

describe('best match on the Usenet tab', () => {
	const rows = [row('Film.2023.1080p.WEB-DL', 5), row('Film.2023.2160p.WEB-DL', 20), row('Film.2023.1080p.BluRay', 9)];
	it('lists what fits first, and the biggest first once it is switched off', () => {
		expect(orderReleases(rows, 'res:1080p').map((each) => each.size / GB)).toEqual([9, 5, 20]);
		expect(orderReleases(rows, '').map((each) => each.size / GB)).toEqual([20, 9, 5]);
		expect(rows[0].size / GB).toBe(5);
	});
});
