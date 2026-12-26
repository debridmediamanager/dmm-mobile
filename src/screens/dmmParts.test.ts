import { createElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';

const { renderToStaticMarkup } = require('react-dom/server') as { renderToStaticMarkup(element: ReactNode): string };
const app = vi.hoisted(() => ({ same: true, renewed: () => undefined as unknown }));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));
vi.mock('../ui', () => ({ styles: {} }));
vi.mock('../theme', () => ({}));
vi.mock('../search', () => ({}));
vi.mock('../AppContext', () => ({
	useApp: () => ({
		snapshot: { connected: { rd: true, tb: true } },
		searchLogins: {},
		sponsor: null,
		loginScope: () => () => app.same,
		// Real-Debrid's is due for renewal: TorBox's is read before that ends.
		providerToken: async (provider: string) => (provider === 'rd' && (await app.renewed()), `${provider}-key`),
	}),
}));

import { useKeys } from './dmmParts';

const keys = () => {
	let read!: ReturnType<typeof useKeys>['read'];
	const Reader = () => ((read = useKeys().read), null);
	renderToStaticMarkup(createElement(Reader));
	return read();
};

it('hands out no key whose account was left while the other was renewed', async () => {
	app.renewed = () => (app.same = false);
	await expect(keys()).rejects.toThrow('changed');
});
it('carries the keys only for as long as they are the logins’', async () => {
	app.same = true;
	app.renewed = () => undefined;
	const { rd, tb, send } = await keys();
	expect([rd, tb]).toEqual(['rd-key', 'tb-key']);
	app.same = false;
	await expect(send('https://dmm.example/api')).rejects.toThrow('changed');
});
