import Constants from 'expo-constants';
import type { SettingsRow } from './UpdateRows';

/**
 * iPhone, iPad and Apple TV: the version only. Every change there comes as an App Store build, so this file must not
 * import expo-updates, which those builds do not link (updates.ios.ts, qa/check-store-bundle.mjs).
 */
export function UpdateRows({ row }: { row: SettingsRow }) {
	return <>{row(`Version ${Constants.expoConfig?.version ?? ''}`.trim(), 'Updates come from the App Store.', null)}</>;
}
