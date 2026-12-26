import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Android permissions', () => {
	it('blocks none that a module of the app asks for', () => {
		const { blockedPermissions } = JSON.parse(readFileSync('app.json', 'utf8')).expo.android as { blockedPermissions: string[] };
		const asked = readdirSync('modules').flatMap((name) => {
			const file = `modules/${name}/android/src/main/AndroidManifest.xml`;
			return existsSync(file) ? [...readFileSync(file, 'utf8').matchAll(/uses-permission android:name="([^"]+)"/g)].map((match) => match[1]) : [];
		});
		expect(asked).toContain('android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK');
		// Music's service crashed the app 30 s in: the app's own block took the permission its module declared.
		expect(asked.filter((name) => blockedPermissions.includes(name))).toEqual([]);
	});
});
