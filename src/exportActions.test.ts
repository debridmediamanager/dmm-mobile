import { createElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';

const { renderToStaticMarkup } = require('react-dom/server') as { renderToStaticMarkup(element: ReactNode): string };
vi.mock('react-native', () => ({ Platform: { OS: 'android', isTV: false }, Text: 'span' }));
vi.mock('expo-file-system', () => import('./test/fakeFiles'));
vi.mock('./AppContext', () => ({ useApp: () => ({}) }));
vi.mock('./theme', () => ({ useAppTheme: () => ({}) }));
vi.mock('./ui', () => ({ styles: {}, Icon: () => null, ActionSheet: () => null, Pressable: ({ accessibilityLabel }: { accessibilityLabel: string }) => `[${accessibilityLabel}]` }));

import type { LibraryItem, ProviderId } from './model';
import { ExportActions } from './screens/ExportActions';

// Every put.io link carries the account's lasting download token (putio.ts): a file of them would hand the account on.
it('exports no links of put.io', () => {
	const shown = (provider: ProviderId) => renderToStaticMarkup(createElement(ExportActions, { item: { provider, files: [{ id: '1', name: 'Sintel.mkv', size: 1 }] } as unknown as LibraryItem }));
	expect((['rd', 'ad', 'tb', 'pm', 'oc', 'dl', 'pt'] as const).filter((provider) => shown(provider) === '[Export]')).toEqual(['rd', 'ad', 'tb', 'pm', 'oc', 'dl']);
});
