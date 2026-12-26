import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { expiryWarning, fetchAccountInfo, type AccountInfo } from '../accountInfo';
import { useApp } from '../AppContext';
import { PROVIDER_META, type ProviderId } from '../model';
import { documentStore } from '../playback';
import { useAppTheme } from '../theme';
import { FilterButton, styles } from '../ui';
import { errorText } from '../offline';

/** Under a connected provider's card, on demand: its plan, when premium ends, points and fair use (DMM web's service card). */
export function AccountPlan({ provider }: { provider: ProviderId }) {
	const theme = useAppTheme();
	const { providerToken } = useApp();
	const [open, setOpen] = useState(false);
	const [info, setInfo] = useState<AccountInfo | null>(null);
	const [note, setNote] = useState('');
	const { label } = PROVIDER_META[provider];
	const toggle = async () => {
		setOpen(!open);
		if (open) return;
		setInfo(null);
		setNote('');
		try {
			const token = await providerToken(provider);
			if (token) setInfo(await fetchAccountInfo(provider, token));
			else setNote('The demo has no plan.');
		} catch (caught) {
			setNote(errorText(caught, 'Could not read this account.'));
		}
	};
	return (
		<View style={{ marginHorizontal: 16, marginBottom: 7, gap: 6 }}>
			<View style={styles.row}><FilterButton label={open ? 'Hide plan' : 'Plan and usage'} accessibilityLabel={`${open ? 'Hide' : 'Show'} ${label} plan and usage`} active={open} onPress={() => void toggle()} /></View>
			{!open ? null : info ? (
				info.facts.map((fact) => (
					<Text key={fact.label} style={{ color: theme.text, fontSize: 13.5 }}><Text style={{ color: theme.muted }}>{fact.label}: </Text>{fact.value}</Text>
				))
			) : note ? <Text style={{ color: theme.muted, fontSize: 13 }}>{note}</Text> : <ActivityIndicator style={{ alignSelf: 'flex-start' }} color={theme.accent} />}
		</View>
	);
}

const warned = documentStore('rd-expiry-v1.json');
/** Home stays open for days: the account is asked about at most this often. */
const ASK_EVERY_MS = 12 * 3600 * 1000;

/** Says that Real-Debrid's premium ends within a week, once a day. */
export function useExpiryWarning(): void {
	const { ready, snapshot, providerToken } = useApp();
	const connected = ready && snapshot.connected.rd;
	const asked = useRef(0);
	useFocusEffect(
		useCallback(() => {
			if (!connected || Date.now() - asked.current < ASK_EVERY_MS) return;
			asked.current = Date.now();
			void providerToken('rd')
				.then((token) => expiryWarning(token, warned))
				.then((warning) => warning && Alert.alert(warning.title, warning.message))
				// Unreachable: asked again when Home comes back into view.
				.catch(() => (asked.current = 0));
		}, [connected, providerToken])
	);
}
