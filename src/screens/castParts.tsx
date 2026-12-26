import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Linking, Modal, Platform, Pressable as RNPressable, ScrollView, Text, View } from 'react-native';
import { useApp } from '../AppContext';
import { canCastItem, castEasynews, castFile, castItem, castName, castRelease, castSettings, NeedsTitle, type Casted, type CastLogin, type CastRelease, type CastService } from '../cast';
import { castLogin, pushCastSettings } from '../castStore';
import type { LibraryItem, ProviderId } from '../model';
import { imdbIdIn, searchTitles, type SearchRow } from '../search';
import { useAppTheme } from '../theme';
import { Icon, Pressable, SearchField, styles, TvScale, useSheetStyles } from '../ui';
import { webPrefs } from '../webPrefs';
import { Note, reasonOf } from './toolParts';

/** Stremio's own links need the app itself: a TV and a phone open them alike. */
export const openStremio = (url: string) => void Linking.openURL(url).catch(() => Alert.alert('Stremio did not open', 'Install Stremio on this device first.'));
/** Without Stremio here the cast still stands, for the TV or computer that has it. */
const openCast = (url: string) => void Linking.openURL(url).catch(() => Alert.alert('Cast', 'Open it in Stremio on any device with your DMM Cast addon.'));

/** Sends casting settings on to the addons set up here once one changes. */
export function useCastSettingsSync() {
	const app = useApp();
	useSyncExternalStore(webPrefs.subscribe, webPrefs.getVersion);
	const now = JSON.stringify((['rd', 'ad', 'tb', 'pm', 'oc', 'dl', 'en'] as const).map((service) => castSettings(service, webPrefs)));
	const sent = useRef<string | null>(null);
	useEffect(() => {
		// The settings read from this device's storage are no change.
		if (sent.current === null) return void webPrefs.load().then(() => { sent.current ??= JSON.stringify((['rd', 'ad', 'tb', 'pm', 'oc', 'dl', 'en'] as const).map((service) => castSettings(service, webPrefs))); });
		if (sent.current === now) return;
		sent.current = now;
		void (async () => pushCastSettings(app, webPrefs, (await app.sponsor?.token()) ?? null))().catch((caught) => Alert.alert('Stremio still uses the old settings', reasonOf(caught)));
	}, [now, app]);
}

/** What a cast button casts: a whole library item, one file of a Real-Debrid torrent, a search result, or an Easynews file. */
export type CastTarget =
	| { item: LibraryItem }
	| { file: Parameters<typeof castFile>[0] }
	| { service: Exclude<ProviderId, 'pt'>; release: CastRelease }
	| { easynews: Parameters<typeof castEasynews>[0] };
export const castTargetService = (target: CastTarget): CastService => ('item' in target ? (target.item.provider as Exclude<ProviderId, 'pt'>) : 'file' in target ? 'rd' : 'easynews' in target ? 'en' : target.service);

/** Casts to Stremio and opens it there; `picker` asks for the title DMM does not know. */
export function useCast() {
	const app = useApp();
	const [busy, setBusy] = useState(false);
	const [asking, setAsking] = useState<{ release: string; target: CastTarget } | null>(null);
	const mounted = useRef(true);
	useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

	const cast = async (target: CastTarget, picked?: string) => {
		const service = castTargetService(target);
		setBusy(true);
		setAsking(null);
		try {
			const login: CastLogin | null = await castLogin(service, app);
			if (!login) throw new Error(`Add your ${castName(service)} login in Tools › DMM Cast first.`);
			let done: Casted;
			if ('item' in target) {
				const known = app.titles.identification(target.item)?.imdbId;
				done = await castItem(target.item, login, picked ? { imdbId: picked } : known ? { imdbId: known, identified: true } : undefined);
			} else if ('file' in target) done = await castFile(target.file, login);
			else if ('easynews' in target) done = await castEasynews(target.easynews, login);
			else done = await castRelease(target.service, target.release, login);
			if (!mounted.current) return;
			if (done.note) Alert.alert('Cast in part', done.note, [{ text: 'Close', style: 'cancel' }, { text: 'Open Stremio', onPress: () => openCast(done.url) }]);
			else openCast(done.url);
		} catch (caught) {
			if (!mounted.current) return;
			if (caught instanceof NeedsTitle) setAsking({ release: caught.release, target });
			else Alert.alert('Could not cast', reasonOf(caught));
		} finally {
			if (mounted.current) setBusy(false);
		}
	};
	const picker = asking ? <TitlePicker release={asking.release} onPick={(imdbId) => void cast(asking.target, imdbId)} onClose={() => setAsking(null)} /> : null;
	return { busy, cast, picker };
}

/** Shows nothing for a library item DMM Cast cannot take. */
export function CastButton({ target, compact = false }: { target: CastTarget; compact?: boolean }) {
	const theme = useAppTheme();
	const { busy, cast, picker } = useCast();
	if ('item' in target && !canCastItem(target.item)) return null;
	const label = busy ? 'Casting…' : 'Cast';
	return (
		<>
			<Pressable accessibilityRole="button" accessibilityLabel="Cast to Stremio" disabled={busy} onPress={() => void cast(target)} style={[styles.outlineButton, { flexDirection: 'row', alignItems: 'center', gap: 5, borderColor: theme.accent, opacity: busy ? 0.55 : 1 }]}>
				<Icon name="cast" size={16} color={theme.accent} />
				{compact ? null : <Text style={[styles.outlineButtonText, { color: theme.accent }]}>{label}</Text>}
			</Pressable>
			{picker}
		</>
	);
}

/** Names a release DMM does not know. */
function TitlePicker({ release, onPick, onClose }: { release: string; onPick: (imdbId: string) => void; onClose: () => void }) {
	const theme = useAppTheme();
	const sheet = useSheetStyles();
	const [typed, setTyped] = useState('');
	const [rows, setRows] = useState<SearchRow[]>([]);
	const [error, setError] = useState('');
	const query = typed.trim();
	const id = imdbIdIn(query);
	useEffect(() => {
		setError('');
		if (query.length < 2 || id) return void setRows([]);
		let active = true;
		const timer = setTimeout(() => void searchTitles(query).then((found) => active && setRows(found)).catch((caught) => active && setError(reasonOf(caught))), 400);
		return () => { active = false; clearTimeout(timer); };
	}, [query, id]);
	const choices = id ? [{ key: id, label: id, imdbId: id }] : rows.flatMap((row) => (row.imdbId ? [{ key: row.key, label: `${row.title}${row.year ? ` (${row.year})` : ''} · ${row.badge}`, imdbId: row.imdbId }] : []));
	return (
		<Modal visible animationType="slide" transparent onRequestClose={onClose}>
			<TvScale>
				<RNPressable focusable={false} style={sheet.backdrop} onPress={onClose} accessibilityLabel="Close title search">
					<RNPressable focusable={false} style={[sheet.sheet, { backgroundColor: theme.surface }]} onPress={() => undefined}>
						<View style={styles.rowBetween}>
							<Text style={[styles.modalTitle, { flex: 1, color: theme.text }]}>What is this?</Text>
							<Pressable accessibilityRole="button" accessibilityLabel="Close title search" onPress={onClose} hitSlop={10}><Icon name="close" size={24} color={theme.muted} /></Pressable>
						</View>
						<Note>{release}</Note>
						<SearchField value={typed} onChangeText={setTyped} placeholder="Title or IMDb id" accessibilityLabel="Search the title to cast as" />
						{error ? <Note danger>{error}</Note> : null}
						<ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: Platform.isTV ? 220 : 300 }} contentContainerStyle={{ gap: 8 }}>
							{choices.map(({ key, label, imdbId }) => (
								<Pressable key={key} accessibilityRole="button" accessibilityLabel={label} onPress={() => onPick(imdbId)} style={[styles.outlineButton, { borderColor: theme.border, minHeight: 44 }]}>
									<Text style={{ color: theme.text, fontSize: 15 }}>{label}</Text>
								</Pressable>
							))}
						</ScrollView>
					</RNPressable>
				</RNPressable>
			</TvScale>
		</Modal>
	);
}
