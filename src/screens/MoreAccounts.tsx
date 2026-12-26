import { useState, useSyncExternalStore } from 'react';
import { Alert, Platform, Switch, Text, View } from 'react-native';
import { useApp } from '../AppContext';
import { PROVIDER_META, type ProviderId } from '../model';
import type { SavedAccount } from '../savedAccounts';
import { useAppTheme } from '../theme';
import { ActionSheet, CredentialInput, FilterButton, Pressable, styles, TextField } from '../ui';
import { SponsorKey } from './PrefsScreen';

const idle = () => () => undefined;

/** Under a provider's card: its other accounts, and signing in to one more (DMM web's SavedAccountsPicker). */
export function AccountSwitcher({ provider }: { provider: ProviderId }) {
	const theme = useAppTheme();
	const { snapshot, accounts, savedAccounts, addAccount, switchAccount, forgetAccount } = useApp();
	useSyncExternalStore(accounts ? accounts.subscribe : idle, () => accounts?.version);
	const [adding, setAdding] = useState(false);
	const [picked, setPicked] = useState<SavedAccount | null>(null);
	const [busy, setBusy] = useState(false);
	const { label } = PROVIDER_META[provider];
	const connected = snapshot.connected[provider];
	const saved = savedAccounts(provider);
	if (!accounts || (!connected && saved.length === 0)) return null;
	const run = async (title: string, work: () => Promise<void>) => {
		setBusy(true);
		try {
			await work();
		} catch (error) {
			Alert.alert(title, error instanceof Error ? error.message : String(error));
		} finally {
			setBusy(false);
		}
	};
	return (
		<>
			<View style={[styles.row, { flexWrap: 'wrap', marginHorizontal: 16, marginBottom: 7 }]}>
				{saved.length ? <Text style={{ color: theme.muted, fontSize: 13 }}>{busy ? 'Switching…' : connected ? 'Switch to' : 'Continue as'}</Text> : null}
				{saved.map((account) => <FilterButton key={account.id} label={account.label} accessibilityLabel={`Saved ${label} account ${account.label}`} active={false} onPress={() => !busy && setPicked(account)} />)}
				{connected ? <FilterButton label={adding ? 'Cancel' : 'Add another account'} accessibilityLabel={adding ? `Cancel adding a ${label} account` : `Add another ${label} account`} active={false} onPress={() => setAdding(!adding)} /> : null}
			</View>
			{adding && connected ? (
				<CredentialInput
					provider={provider}
					connected={false}
					busy={busy}
					onConnect={async (credential) => {
						setBusy(true);
						try {
							await addAccount(provider, credential);
							setAdding(false);
						} finally {
							setBusy(false);
						}
					}}
					onDisconnect={async () => undefined}
				/>
			) : null}
			{picked ? (
				<ActionSheet
					title={`${label} · ${picked.label}`}
					actions={[
						{ label: connected ? 'Switch to this account' : 'Sign in with this account', onPress: () => void run('Could not switch', () => switchAccount(provider, picked.id)) },
						{ label: 'Remove from saved accounts', destructive: true, onPress: () => void run('Could not remove', () => forgetAccount(provider, picked.id)) },
					]}
					onClose={() => setPicked(null)}
				/>
			) : null}
		</>
	);
}

/** The sign-ins that need no debrid account: the DMM API key and Easynews. Either alone opens all but the library. */
export function OtherSignIns({ typing }: { typing: boolean }) {
	const { sponsor, easynews } = useApp();
	useSyncExternalStore(sponsor ? sponsor.subscribe : idle, () => sponsor?.version);
	useSyncExternalStore(easynews ? easynews.subscribe : idle, () => easynews?.version);
	// On a TV, forms show once typing with the remote was asked for.
	const shows = (signedIn: boolean) => !Platform.isTV || typing || signedIn;
	return (
		<>
			{easynews && shows(Boolean(easynews.username)) ? <Easynews /> : null}
			{sponsor && shows(Boolean(sponsor.apiKey)) ? <SponsorKey /> : null}
		</>
	);
}

const TO_ZURG = 'Show Send to zurg on Easynews results';
function Easynews() {
	const theme = useAppTheme();
	const account = useApp().easynews!;
	const [username, setUsername] = useState('');
	const [password, setPassword] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const signIn = async () => {
		setBusy(true);
		setError('');
		try {
			await account.signIn(username, password);
			setPassword('');
		} catch (caught) {
			setError(caught instanceof Error ? caught.message : String(caught));
		} finally {
			setBusy(false);
		}
	};
	const input = [styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.input }];
	const off = busy || !username.trim() || !password;
	return (
		<View style={[styles.accountCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
			<View style={styles.rowBetween}>
				<Text style={[styles.accountTitle, { color: theme.text }]}>Easynews</Text>
				<Text style={[styles.connected, { color: account.username ? '#16803c' : theme.muted }]}>{account.username ? 'Connected' : 'Not connected'}</Text>
			</View>
			{account.username ? (
				<>
					<View style={styles.rowBetween}>
						<Text style={[styles.accountLabel, { color: theme.muted }]}>Account: {account.username}</Text>
						<Pressable accessibilityRole="button" accessibilityLabel="Disconnect Easynews" onPress={() => void account.signOut()} style={[styles.outlineButton, { borderColor: theme.danger }]}>
							<Text style={[styles.outlineButtonText, { color: theme.danger }]}>Disconnect</Text>
						</Pressable>
					</View>
					<View style={[styles.rowBetween, { gap: 12 }]}>
						<Text style={{ color: theme.text, fontSize: 15, flex: 1 }}>{TO_ZURG}</Text>
						<Switch accessibilityLabel={TO_ZURG} value={account.sendsToZurg} onValueChange={(on) => void account.setSendsToZurg(on).catch((caught) => setError(caught instanceof Error ? caught.message : String(caught)))} trackColor={{ true: theme.accent, false: theme.border }} thumbColor={Platform.OS === 'android' ? theme.surface : undefined} />
					</View>
				</>
			) : (
				<>
					<TextField accessibilityLabel="Easynews username" value={username} onChangeText={setUsername} placeholder="Username" placeholderTextColor={theme.muted} autoCapitalize="none" autoCorrect={false} style={input} />
					<TextField accessibilityLabel="Easynews password" value={password} onChangeText={setPassword} onSubmitEditing={() => void (off ? undefined : signIn())} placeholder="Password" placeholderTextColor={theme.muted} secureTextEntry autoCapitalize="none" autoCorrect={false} style={input} />
					<Pressable accessibilityRole="button" accessibilityLabel="Sign in to Easynews" disabled={off} onPress={() => void signIn()} style={[styles.primaryButton, { backgroundColor: theme.accent, opacity: off ? 0.55 : 1 }]}>
						<Text style={[styles.primaryButtonText, { color: theme.onAccent }]}>{busy ? 'Checking…' : 'Sign in'}</Text>
					</Pressable>
				</>
			)}
			{error ? <Text style={[styles.inlineError, { color: theme.danger }]}>{error}</Text> : null}
		</View>
	);
}
