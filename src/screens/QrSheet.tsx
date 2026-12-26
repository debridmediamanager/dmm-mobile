import { Modal, Pressable as RNPressable, Text, View } from 'react-native';
import { useAppTheme } from '../theme';
import { Pressable, QrCode, styles, TvScale, useSheetStyles } from '../ui';

// Only discovery's screens import this: it stays out of the Apple bundle with them.
/** A TV's way to a web page, DMM's unless `detail` says otherwise: a QR code for a phone to open it. */
export function QrSheet({ title, url, detail = 'Scan to open it on DMM with your phone; what you add there shows up here.', onClose }: { title: string; url: string; detail?: string; onClose: () => void }) {
	const theme = useAppTheme();
	const sheet = useSheetStyles();
	return (
		<Modal visible animationType="fade" transparent onRequestClose={onClose}>
			<TvScale>
				<RNPressable focusable={false} style={sheet.backdrop} onPress={onClose}>
					<View style={[sheet.sheet, { backgroundColor: theme.surface, alignItems: 'center', gap: 12 }]}>
						<Text style={[styles.modalTitle, { color: theme.text, textAlign: 'center' }]}>{title}</Text>
						<QrCode value={url} size={220} />
						<Text style={{ color: theme.muted, fontSize: 13.5, textAlign: 'center' }}>{detail}</Text>
						<Pressable hasTVPreferredFocus accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={[styles.outlineButton, { borderColor: theme.accent, alignSelf: 'stretch', alignItems: 'center' }]}>
							<Text style={[styles.outlineButtonText, { color: theme.accent }]}>Close</Text>
						</Pressable>
					</View>
				</RNPressable>
			</TvScale>
		</Modal>
	);
}
