import { describe, expect, it } from 'vitest';
import { isPhonePlayer, isWide, topClearance, usesSystemTabs, WIDE } from './layout';

describe('tablet layout breakpoint', () => {
	it('keeps every phone in portrait on the phone layout', () => {
		// iPhone SE, a 360-dp Android phone, iPhone 17 Pro Max, the folded iPhone Duo (466 points) and the widest Android phones.
		for (const width of [320, 360, 375, 412, 440, 466, 599]) expect(isWide(width, false)).toBe(false);
	});

	it('gives the unfolded iPhone Duo, 600-dp Android tablets and every TV the tablet layout', () => {
		expect(WIDE).toBe(600);
		for (const width of [600, 669, 700, 744, 1024]) expect(isWide(width, false)).toBe(true);
		expect(isWide(540, true)).toBe(true);
	});

	it('keeps the player on its phone layout below 600 on the short side, as before', () => {
		expect(isPhonePlayer(874, 402, false)).toBe(true);
		expect(isPhonePlayer(951, 669, false)).toBe(false);
		expect(isPhonePlayer(960, 540, true)).toBe(false);
	});
});

describe("iOS's own tab bar", () => {
	it('is for an iPhone only', () => {
		expect(usesSystemTabs('ios', false, false)).toBe(true);
	});

	it('leaves iPad, Apple TV, Android, Android TV and the web on the app tabs', () => {
		expect(usesSystemTabs('ios', false, true)).toBe(false);
		expect(usesSystemTabs('ios', true, false)).toBe(false);
		expect(usesSystemTabs('android', false, false)).toBe(false);
		expect(usesSystemTabs('android', true, false)).toBe(false);
		expect(usesSystemTabs('web', false, false)).toBe(false);
	});
});

describe('room above a page', () => {
	it("keeps 20 points on iOS, where an iPhone Duo on its side reserves nothing for the display's corners", () => {
		expect(topClearance('ios')).toBe(20);
	});

});
