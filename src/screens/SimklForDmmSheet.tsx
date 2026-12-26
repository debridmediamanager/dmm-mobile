import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Modal, Platform, Text, View } from 'react-native';
import { errorText } from '../offline';
import { awaitSimklLink, SIMKL_READ, simklForDmm, startSimklLink, type SimklForDmm, type TrackerLink } from '../simkl';
import { useAppTheme } from '../theme';
import { Pressable, QrCode, styles, TvScale, useSheetStyles } from '../ui';

/** Links Simkl once more, read only and for DMM alone: it reads followed lists while no app is open. The app's own sign-in is not shared. */
export function SimklForDmmSheet({ onLinked, onClose }: { onLinked: (simkl: SimklForDmm) => void; onClose: () => void }) {
	const theme = useAppTheme();
	const sheet = useSheetStyles();
	const [link, setLink] = useState<TrackerLink | null>(null);
	const [error, setError] = useState('');
	useEffect(() => {
		let gone = false;
		void (async () => {
			const started = await startSimklLink(undefined, SIMKL_READ);
			if (gone) return;
			setLink(started);
			const login = await awaitSimklLink(started, () => gone);
			if (login && !gone) onLinked(simklForDmm(login));
		})().catch((caught) => !gone && setError(errorText(caught)));
		return () => void (gone = true);
		// Once per opening.
	}, []);
	const muted = { color: theme.muted, fontSize: 13.5, textAlign: 'center' } as const;
	return (
		<Modal visible animationType="fade" transparent onRequestClose={onClose}>
			<TvScale>
				<View style={sheet.backdrop}>
					<View style={[sheet.sheet, { backgroundColor: theme.surface, alignItems: 'center', gap: 12 }]}>
						<Text style={[styles.modalTitle, { color: theme.text, textAlign: 'center' }]}>Let DMM read your Simkl lists</Text>
						<Text style={muted}>DMM checks followed lists every six hours, so it needs its own read-only sign-in. You approve it once.</Text>
						{error ? <Text accessibilityLiveRegion="polite" style={{ color: theme.danger, fontSize: 13.5, textAlign: 'center' }}>{error}</Text> : !link ? <ActivityIndicator color={theme.accent} /> : (
							<>
								{Platform.isTV ? <QrCode value={link.verifyUrl} size={180} /> : null}
								<Text style={muted}>{Platform.isTV ? `Scan the code with your phone, or open ${link.page} and enter:` : `Approve this code on ${link.page}:`}</Text>
								<Text selectable={!Platform.isTV} accessibilityLabel={`Simkl code ${link.userCode}`} style={[styles.deviceCode, { color: theme.text }]}>{link.userCode}</Text>
								{Platform.isTV ? null : (
									<Pressable accessibilityRole="link" accessibilityLabel={`Open ${link.page}`} onPress={() => void Linking.openURL(link.verifyUrl).catch((caught) => setError(errorText(caught)))} style={[styles.primaryButton, { backgroundColor: theme.accent, alignSelf: 'stretch' }]}>
										<Text style={[styles.primaryButtonText, { color: theme.onAccent }]}>Open {link.page}</Text>
									</Pressable>
								)}
							</>
						)}
						<Pressable hasTVPreferredFocus accessibilityRole="button" accessibilityLabel="Cancel" onPress={onClose} style={[styles.outlineButton, { borderColor: theme.accent, alignSelf: 'stretch', alignItems: 'center' }]}>
							<Text style={[styles.outlineButtonText, { color: theme.accent }]}>Cancel</Text>
						</Pressable>
					</View>
				</View>
			</TvScale>
		</Modal>
	);
}
