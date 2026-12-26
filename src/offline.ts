import { Platform } from 'react-native';
import { PROVIDERS, PROVIDER_META } from './model';

/** What Android says when a request finds no network, through React Native's fetch or Expo's; a browser's for the preview. */
const NO_NETWORK = /network request failed|failed to fetch|unable to resolve host|failed to connect to|network is unreachable|no address associated/i;
const names = PROVIDERS.map((id) => `${PROVIDER_META[id].label}: `);

/**
 * DMM web's offline page, as a line every error banner has room for. A banner lists one failure a line, so each keeps
 * the provider it names. Apple's apps keep their own wording.
 */
export const plainError = (message: string): string =>
	Platform.OS === 'ios' ? message : message.split('\n').map((line) => (NO_NETWORK.test(line) ? `${names.find((name) => line.startsWith(name)) ?? ''}No connection. Check your internet and try again.` : line)).join('\n');

/** Why something failed, as a screen shows it; `otherwise` is for what was thrown without a reason. */
export const errorText = (error: unknown, otherwise = String(error)): string => plainError(error instanceof Error ? error.message : otherwise);
