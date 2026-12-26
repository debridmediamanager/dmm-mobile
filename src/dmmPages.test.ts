import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'ios', isTV: false } }));

import { dmmPageLink, showsSearchTab } from './dmmPages';
import { discovery } from './screens/discovery.ios';

describe('links to DMM title pages', () => {
	// App Review 5.6, 2026-12-07: a real account reached DMM's releases from the app; the review's demo key never could.
	it('never link from iPhone, iPad or Apple TV, so App Review sees what every user gets', () => {
		expect(dmmPageLink('ios', false)).toBe('none');
		expect(dmmPageLink('ios', true)).toBe('none');
		expect(showsSearchTab(dmmPageLink('ios', false))).toBe(false);
		expect(showsSearchTab(dmmPageLink('ios', true))).toBe(false);
		expect(discovery).toBeNull();
	});

	it('stay on Android: the browser on phones and tablets, a QR code on a TV', () => {
		expect(dmmPageLink('android', false)).toBe('browser');
		expect(dmmPageLink('android', true)).toBe('qr');
		expect(showsSearchTab('browser')).toBe(true);
		expect(showsSearchTab('qr')).toBe(true);
	});
});
