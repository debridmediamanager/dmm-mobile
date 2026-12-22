(globalThis as Record<string, unknown>).__DEV__ = false;

// expo-constants needs the native runtime. Tests get the app version the build would embed.
import { vi } from 'vitest';
import app from './app.json';
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: app.expo.version } } }));
