import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('links the hardware decoder probe on both Apple simulators', () => {
	const pod = new URL('../node_modules/@lunarr/vlc-player/', import.meta.url);
	const probe = readFileSync(new URL('ios/VLCPlayerModule.mm', pod), 'utf8');
	const spec = readFileSync(new URL('react-native-vlc-player.podspec', pod), 'utf8');
	// VLCKit on devices can supply the framework transitively. Its simulator slices do not.
	if (probe.includes('VTIsHardwareDecodeSupported')) expect(spec).toMatch(/^\s*s\.frameworks?\s*=.*['"]VideoToolbox['"]/m);
});
