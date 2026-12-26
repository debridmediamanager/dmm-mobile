import { Modal, Platform, Pressable as RNPressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { copyDetails, type DetailSection, type FileProbe } from '../mediaInfo';
import { useAppTheme } from '../theme';
import { Icon, Pressable, styles, TV_SCALE, TvScale, useSheetStyles } from '../ui';

/** Everything ffprobe knows of one copy: the file, the picture, every audio and subtitle track with its flags. */
export function CopyDetails({ title, probe, name, onClose }: { title: string; probe: FileProbe; name: string; onClose: () => void }) {
	return <DetailSheet title={title} sections={copyDetails(probe, name)} note="From DMM: what ffprobe read of this file when someone's zurg or app played it." onClose={onClose} />;
}

/** Facts under headings. On a TV each row takes focus, so the remote scrolls the list. */
export function DetailSheet({ title, sections, note, onClose }: { title: string; sections: readonly DetailSection[]; note?: string; onClose: () => void }) {
	const theme = useAppTheme();
	const sheetStyles = useSheetStyles();
	const listHeight = useWindowDimensions().height / TV_SCALE - 170;
	return (
		<Modal visible animationType="slide" transparent onRequestClose={onClose}>
			<TvScale>
				<RNPressable focusable={false} style={sheetStyles.backdrop} onPress={onClose} accessibilityLabel="Close media details">
					<RNPressable focusable={false} style={[sheetStyles.sheet, { backgroundColor: theme.surface }]} onPress={() => undefined}>
						<View style={styles.rowBetween}>
							<Text style={[styles.modalTitle, { flex: 1, color: theme.text, fontSize: 19 }]}>{title}</Text>
							<Pressable hasTVPreferredFocus={Platform.isTV} accessibilityRole="button" accessibilityLabel="Close media details" onPress={onClose} hitSlop={10}><Icon name="close" size={24} color={theme.muted} /></Pressable>
						</View>
						<ScrollView style={{ maxHeight: listHeight }} contentContainerStyle={{ paddingBottom: 8 }}>
							{sections.map((section) => (
								<View key={section.title} style={{ marginTop: 10 }}>
									<Text style={{ color: theme.muted, fontSize: 12.5, fontWeight: '700', textTransform: 'uppercase', marginBottom: 2 }}>{section.title}</Text>
									{section.rows.map((row, n) => (
										<Pressable key={n} focusable={Platform.isTV} style={{ paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: theme.border }}>
											<Text style={{ color: theme.text, fontSize: 14.5, lineHeight: 20 }}>{row.text}</Text>
											{row.note ? <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 17 }}>{row.note}</Text> : null}
										</Pressable>
									))}
								</View>
							))}
							{note ? <Text style={{ color: theme.muted, fontSize: 12, marginTop: 10 }}>{note}</Text> : null}
						</ScrollView>
					</RNPressable>
				</RNPressable>
			</TvScale>
		</Modal>
	);
}
