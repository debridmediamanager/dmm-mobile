import { createElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';

const { renderToStaticMarkup } = require('react-dom/server') as { renderToStaticMarkup(element: ReactNode): string };

const accounts = vi.hoisted(() => [{ id: 'ann', token: '1' }, { id: 'bob', token: '2' }]);
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: 'div' }));
vi.mock('expo-secure-store', () => ({}));
vi.mock('expo-keep-awake', () => ({}));
vi.mock('expo-file-system', () => import('../test/fakeFiles'));
vi.mock('../video', () => ({ default: 'div' }));
vi.mock('../backgroundMusic', () => ({ backgroundMusic: null }));
vi.mock('../playback', () => ({ documentStore: () => ({}) }));
// Neither login has told its name yet.
vi.mock('../AppContext', () => ({
	useApp: () => ({ ready: true, snapshot: { connected: { rd: true }, labels: {} }, loginForDmm: async () => accounts.shift(), loginScope: () => () => true, providerAccount: async () => accounts.shift() ?? null }),
}));

import { oneAccount } from '../musicFiles';
import { musicLogin } from '../musicStore';
import { MusicHost } from './MusicHost';

it('tells accounts apart by their id, so a download never goes on with another', async () => {
	renderToStaticMarkup(createElement(MusicHost));
	const token = oneAccount(() => musicLogin.current());
	expect((await token()).token).toBe('1');
	await expect(token()).rejects.toThrow('another account');
	await expect(token()).rejects.toThrow('Log in');
});
