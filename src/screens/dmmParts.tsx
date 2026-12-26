import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { useApp } from '../AppContext';
import { http, LoginChanged, whileSame } from '../dmmCall';
import { errorText } from '../offline';
import { searchTitles, type SearchRow } from '../search';
import { searchToken } from '../searchToken';
import { useAppTheme } from '../theme';
import { Icon, Pressable, styles, TextField, TvScale, useSheetStyles, type IconName } from '../ui';

/** What the transfers, requests and wanted screens share. Only discovery's screens import this: it stays out of the Apple bundle. */
export const edges: Array<'top' | 'bottom'> = Platform.isTV ? ['top', 'bottom'] : ['bottom'];
export const PADDING = 12;

/** The keys DMM's jobs run with, read fresh: a Real-Debrid device login renews its own. `send` carries them, and a sponsor token read after them, for as long as they are the logins'. */
export function useKeys() {
	const { loginScope, providerToken, searchLogins, sponsor, snapshot } = useApp();
	searchToken.identities = searchLogins.identities;
	const { rd, tb } = snapshot.connected;
	const read = useCallback(async () => {
		const still = loginScope('rd', 'tb', 'dmm');
		const [rdKey, tbKey] = await Promise.all([rd ? providerToken('rd') : null, tb ? providerToken('tb') : null]);
		if (!still()) throw new LoginChanged();
		return { rd: rdKey, tb: tbKey, send: whileSame(still, http) };
	}, [loginScope, providerToken, rd, tb]);
	const sponsorToken = useCallback(async () => (sponsor ? sponsor.token().catch(() => null) : null), [sponsor]);
	return { read, sponsorToken, hasRd: rd, hasTb: tb };
}

export function Tag({ label, color }: { label: string; color?: string }) {
	const theme = useAppTheme();
	return (
		<View style={{ borderWidth: 1, borderRadius: 5, paddingHorizontal: 5, paddingVertical: 1, borderColor: color ?? theme.border }}>
			<Text style={{ color: color ?? theme.muted, fontSize: 11.5, fontWeight: '600' }}>{label}</Text>
		</View>
	);
}

/** A list row: its text opens something (or only takes a TV remote's focus, so the list can scroll), its buttons sit beside it. */
export function ActionRow({ title, label, onPress, children, actions }: { title: string; label: string; onPress?: () => void; children: ReactNode; actions?: ReactNode }) {
	const theme = useAppTheme();
	return (
		<View style={[styles.row, { paddingRight: PADDING, borderBottomWidth: 1, borderBottomColor: theme.border }]}>
			<Pressable accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={label} disabled={!onPress && !Platform.isTV} onPress={onPress ?? (() => undefined)} style={({ pressed, focused }) => ({ flex: 1, minWidth: 0, gap: 4, paddingLeft: PADDING, paddingVertical: 10, backgroundColor: focused || (pressed && onPress) ? theme.surface : 'transparent' })}>
				<Text numberOfLines={2} style={{ color: theme.text, fontSize: 14.5, fontWeight: '600' }}>{title}</Text>
				{children}
			</Pressable>
			{actions}
		</View>
	);
}

export function SmallButton({ label, accessibilityLabel = label, icon, color, onPress, disabled = false, active = false }: { label: string; accessibilityLabel?: string; icon?: IconName; color?: string; onPress: () => void; disabled?: boolean; active?: boolean }) {
	const theme = useAppTheme();
	const line = color ?? theme.accent;
	return (
		<Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ selected: active, disabled }} disabled={disabled} onPress={onPress} style={[styles.outlineButton, { flexDirection: 'row', alignItems: 'center', gap: 5, borderColor: line, backgroundColor: active ? line : 'transparent', opacity: disabled ? 0.55 : 1 }]}>
			{icon ? <Icon name={icon} size={16} color={active ? theme.onAccent : line} /> : null}
			<Text style={[styles.outlineButtonText, { color: active ? theme.onAccent : line }]}>{label}</Text>
		</Pressable>
	);
}

/** A bottom sheet with a heading, a close button and whatever it holds. */
export function Sheet({ title, detail, onClose, children }: { title: string; detail?: string; onClose: () => void; children: ReactNode }) {
	const theme = useAppTheme();
	const sheet = useSheetStyles();
	return (
		<Modal visible animationType="slide" transparent onRequestClose={onClose}>
			<TvScale>
				<KeyboardAvoidingView behavior="padding" style={sheet.backdrop}>
					<View style={[sheet.sheet, { backgroundColor: theme.surface, maxHeight: '90%' }]}>
						<View style={styles.rowBetween}>
							<Text style={[styles.modalTitle, { color: theme.text, flex: 1 }]}>{title}</Text>
							<Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={10}><Icon name="close" size={24} color={theme.muted} /></Pressable>
						</View>
						{detail ? <Text numberOfLines={2} style={{ color: theme.muted, fontSize: 13 }}>{detail}</Text> : null}
						{children}
					</View>
				</KeyboardAvoidingView>
			</TvScale>
		</Modal>
	);
}

export interface TitlePick {
	imdbId: string;
	title: string;
	/** Unknown for a pasted IMDb id. */
	kind?: 'movie' | 'tv';
}

/** DMM web's title picker: which film or show a release is, by name or a pasted IMDb id. */
export function TitlePicker({ initial, onPick }: { initial: string; onPick: (pick: TitlePick) => void }) {
	const theme = useAppTheme();
	const [query, setQuery] = useState(initial);
	const [rows, setRows] = useState<SearchRow[] | null>(null);
	const [error, setError] = useState('');
	const text = query.trim();
	const pasted = /^tt\d+$/.test(text);
	useEffect(() => {
		setError('');
		if (pasted || text.length < 2) return setRows([]);
		let current = true;
		const timer = setTimeout(() => {
			searchTitles(text).then(
				(found) => current && setRows(found.filter((row) => row.imdbId).slice(0, 8)),
				(caught) => current && (setRows([]), setError(errorText(caught)))
			);
		}, 300);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [pasted, text]);
	const option = (key: string, label: string, detail: string, pick: TitlePick) => (
		<Pressable key={key} accessibilityRole="button" accessibilityLabel={`${label}, ${detail}`} onPress={() => onPick(pick)} style={[styles.rowBetween, { minHeight: 46, borderWidth: 1, borderColor: theme.border, borderRadius: 9, paddingHorizontal: 12, marginBottom: 6 }]}>
			<Text numberOfLines={1} style={{ color: theme.text, fontSize: 15, fontWeight: '600', flex: 1 }}>{label}</Text>
			<Text style={{ color: theme.muted, fontSize: 12.5 }}>{detail}</Text>
		</Pressable>
	);
	return (
		<>
			<TextField accessibilityLabel="Title or IMDb id" value={query} onChangeText={setQuery} placeholder="Title or IMDb id" autoCorrect={false} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.input }]} />
			<ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 320 }}>
				{pasted ? option(text, text, 'IMDb id', { imdbId: text, title: text }) : rows?.map((row) => option(row.key, row.title, [row.badge, row.year].filter(Boolean).join(' · '), { imdbId: row.imdbId!, title: row.title, kind: row.badge === 'Show' ? 'tv' : 'movie' }))}
				{!pasted && (error || rows?.length === 0) ? <Text style={{ color: error ? theme.danger : theme.muted, fontSize: 13.5 }}>{error || (text.length < 2 ? 'Type the title' : 'Nothing found')}</Text> : null}
			</ScrollView>
		</>
	);
}
