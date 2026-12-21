import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Platform, Switch } from 'react-native';
import * as Updates from 'expo-updates';
import { useAppTheme } from '../theme';
import { autoFixesOn, fixesAvailable, setAutoFixes } from '../updates';
import { FilterButton } from '../ui';

/** Builds one Settings row; SettingsScreen passes its own so these look like the rest. */
export type SettingsRow = (title: string, detail: string, control: ReactNode) => ReactNode;

/**
 * Settings → Get fixes automatically and Version, with Check / Restart (docs/releasing.md). Android and the web.
 * iPhone, iPad and Apple TV use UpdateRows.ios.tsx, which shows the version alone and never imports expo-updates.
 */
export function UpdateRows({ row }: { row: SettingsRow }) {
	const theme = useAppTheme();
	const updates = Updates.useUpdates();
	const [checking, setChecking] = useState(false);
	// Get fixes automatically: null until read.
	const [autoFixes, setAutoFixesState] = useState<boolean | null>(null);
	useEffect(() => void (fixesAvailable() && autoFixesOn().then(setAutoFixesState)), []);
	const switchAutoFixes = (on: boolean) => void setAutoFixes(on).then(() => setAutoFixesState(on), (caught) => Alert.alert('Could not save the setting', caught instanceof Error ? caught.message : String(caught)));

	// With fixes on, the app also checks on every start and applies a downloaded update on the next one; this is for a TV left running.
	const updateApp = async () => {
		if (updates.isUpdatePending) return void Updates.reloadAsync();
		setChecking(true);
		try {
			if ((await Updates.checkForUpdateAsync()).isAvailable) await Updates.fetchUpdateAsync();
			else Alert.alert('DMM Mobile is up to date');
		} catch (caught) {
			Alert.alert('Could not check for updates', caught instanceof Error ? caught.message : String(caught));
		} finally {
			setChecking(false);
		}
	};
	const running = updates.currentlyRunning;
	const versionDetail = Platform.OS !== 'android' ? 'Updates come from the App Store.' : !Updates.isEnabled ? 'Updates are off in this build.' : running.isEmbeddedLaunch || !running.createdAt ? 'As installed.' : `Updated ${running.createdAt.toLocaleString()}.`;

	return (
		<>
			{autoFixes !== null
				? row(
						'Get fixes automatically',
						'Downloads small updates to the app from debridmediamanager.com and uses them from the next start. They come straight from us, without the checks of the store or repository you installed DMM Mobile from.',
						<Switch accessibilityLabel="Get fixes automatically" value={autoFixes} onValueChange={switchAutoFixes} trackColor={{ true: theme.accent, false: theme.border }} thumbColor={Platform.OS === 'android' ? theme.surface : undefined} />
					)
				: null}
			{row(`Version ${Updates.runtimeVersion ?? ''}`.trim(), updates.isUpdatePending ? `${versionDetail} An update is ready.` : versionDetail, fixesAvailable() ? <FilterButton label={updates.isUpdatePending ? 'Restart' : checking ? 'Checking…' : 'Check'} active={updates.isUpdatePending} onPress={() => void (checking ? undefined : updateApp())} /> : null)}
		</>
	);
}
