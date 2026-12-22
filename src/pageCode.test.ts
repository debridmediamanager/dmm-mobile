import { describe, expect, it, vi } from 'vitest';
import { pageCodeButton, scrollOncePerOpening } from './pageCode';

describe('page codes on a TV', () => {
	it('opens a code, switches to the other page, and hides the open one', () => {
		expect(pageCodeButton(null, '/privacy', 'Privacy policy')).toEqual({ label: 'Show code', accessibilityLabel: 'Show Privacy policy QR code', active: false, next: '/privacy' });
		expect(pageCodeButton('/privacy', '/privacy', 'Privacy policy')).toEqual({ label: 'Hide code', accessibilityLabel: 'Hide Privacy policy QR code', active: true, next: null });
		expect(pageCodeButton('/privacy', '/support', 'Help and support')).toMatchObject({ label: 'Show code', accessibilityLabel: 'Show Help and support QR code', next: '/support' });
	});

	it('scrolls once per opening, not on every later layout', () => {
		const scroll = vi.fn();
		const scroller = scrollOncePerOpening(scroll);
		scroller.laidOut();
		expect(scroll).not.toHaveBeenCalled();
		scroller.opened();
		scroller.laidOut();
		scroller.laidOut();
		expect(scroll).toHaveBeenCalledTimes(1);
		scroller.opened();
		scroller.laidOut();
		expect(scroll).toHaveBeenCalledTimes(2);
	});
});
