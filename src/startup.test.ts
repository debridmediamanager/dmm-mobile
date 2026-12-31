import { createElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { AppProvider, useApp } from './AppContext';
import { LibrarySession } from './session';
import { loadDmmOrigin } from './settings';
import { DMM_ORIGIN, OFFICIAL_DMM_ORIGIN } from './tvLink';

const { renderToStaticMarkup } = require('react-dom/server') as { renderToStaticMarkup(element: ReactNode): string };
const store = vi.hoisted(() => ({ read: async (): Promise<string | null> => null }));
vi.mock('expo-secure-store', () => ({ getItemAsync: () => store.read(), setItemAsync: async () => undefined, deleteItemAsync: async () => undefined }));
vi.mock('expo-file-system', () => ({ Paths: { cache: '', document: '' }, File: class { exists = false; create() {} write() {} } }));
vi.mock('react-native', () => ({ Platform: { OS: 'ios', isTV: false }, AppState: { addEventListener: () => ({ remove: () => undefined }) } }));

it('stops the start when the saved DMM server cannot be read, rather than use debridmediamanager.com', async () => {
	store.read = async () => { throw new Error('Keychain is locked'); };
	await expect(loadDmmOrigin()).rejects.toThrow('Keychain is locked');
	store.read = async () => 'https://dmm.example.com';
	await loadDmmOrigin();
	expect(DMM_ORIGIN).toBe('https://dmm.example.com');
	expect(DMM_ORIGIN).not.toBe(OFFICIAL_DMM_ORIGIN);
});

// Home and Calendar mount before the saved logins are read and start a sync: a tracker left beside the demo by an older
// build must not sync before the start has unlinked it.
it('gives the first screens no tracker until the saved logins are read', () => {
	const session = new LibrarySession(undefined, undefined, { restore: async () => null, save: async () => undefined } as never);
	expect(session.trakt).toBeTruthy();
	let first: ReturnType<typeof useApp> | null = null;
	const Probe = () => { first = useApp(); return null; };
	renderToStaticMarkup(createElement(AppProvider, { session, children: createElement(Probe) }));
	expect(first).toMatchObject({ ready: false, trakt: null, simkl: null, trackers: [] });
});
