import { describe, expect, it, vi } from 'vitest';
const platform = vi.hoisted(() => ({ OS: 'android' }));
vi.mock('react-native', () => ({ Platform: platform }));
import { errorText, plainError } from './offline';

const NONE = 'No connection. Check your internet and try again.';
describe('offline errors', () => {
	it('says there is no connection for what a phone without a network reports', () => {
		expect(['Network request failed', 'fetch failed: java.net.UnknownHostException: Unable to resolve host "api.real-debrid.com": No address associated with hostname'].map(plainError)).toEqual([NONE, NONE]);
	});
	it("keeps the provider, and every other provider's own reason", () => {
		expect(plainError('Real-Debrid: Network request failed\nTorBox: This key was refused.')).toBe(`Real-Debrid: ${NONE}\nTorBox: This key was refused.`);
	});
	it('says it wherever a DMM call failed, not only in a banner', () => {
		// What Send notice showed on an emulator in airplane mode, 2026-12-26.
		expect(errorText(new Error('fetch failed: java.net.UnknownHostException: Unable to resolve host "debridmediamanager.com": No address associated with hostname'))).toBe(NONE);
		expect(errorText(new Error('Enter your full name.'))).toBe('Enter your full name.');
	});
	it('leaves the Apple apps alone', () => {
		platform.OS = 'ios';
		expect(plainError('Network request failed')).toBe('Network request failed');
		platform.OS = 'android';
	});
});
