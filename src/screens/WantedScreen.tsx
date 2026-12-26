import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ActivityIndicator, Alert, FlatList, Linking, Platform, RefreshControl, ScrollView, Text, View } from 'react-native';
import { File } from 'expo-file-system';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { useApp } from '../AppContext';
import { confirmNativeAction } from '../confirmAction';
import { errorText } from '../dmmCall';
import type { RootStackParamList } from '../navigation';
import { documentStore } from '../playback';
import { dmmPageUrl } from '../search';
import type { SimklForDmm } from '../simkl';
import { useAppTheme } from '../theme';
import { seasonRange } from '../titles';
import { ActionSheet, DropdownChip, EmptyState, ErrorBanner, FilterButton, IconButton, Pressable, Screen, SearchField, styles, TextField, type SheetAction } from '../ui';
import { bytesAsBlob, followSummary, importSummary, isWanted, lastRead, needsSimklLink, needsSimklOnDmm, onWantedChange, seasonsLabel, shownItems, simklListUrl, SORTS, STATUSES, toggled, traktListUrl, unreadWarning, wantedApi, wantedChanged, wantLabel, type FollowedList, type WantedApi, type WantedItem, type WantedQuery } from '../wanted';
import { shortDate, timeAgo } from '../web/utils/timeAgo';
import { episodeCode, episodeRanges, KIND_WORDS, progressLabel, REASON_WORDS } from '../web/utils/wantedProgress';
import { WANTED_GUIDE_URL, wantedUnread, type WantedUnread } from '../web/utils/wantedUnread';
import { deflatedZipMember } from '../web/utils/zipEntry';
import { ActionRow, edges, PADDING, SmallButton, Tag } from './dmmParts';
import { useRead } from './ExploreScreen';
import { useTrackerLists } from './hooks';
import { TvHeading } from './ListsScreen';
import { SponsorKey } from './PrefsScreen';
import { QrSheet } from './QrSheet';
import { SimklForDmmSheet } from './SimklForDmmSheet';
import { PosterCard } from './TitlesView';

const GAP = 10;
const MIN_CARD = 104;
const none = () => () => undefined;
const zero = () => 0;
const pickerModule = () => import('expo-document-picker');
type Navigation = NativeStackNavigationProp<RootStackParamList>;

/** The sponsor's routes, and whether the sponsorship is active; a token near its end is renewed on the way. */
function useWanted(): { api: WantedApi; active: boolean; available: boolean } {
	const { sponsor } = useApp();
	useSyncExternalStore(sponsor ? sponsor.subscribe : none, sponsor ? sponsor.getVersion : zero);
	useEffect(() => void sponsor?.token().catch(() => undefined), [sponsor]);
	const api = useMemo(() => wantedApi(async () => (sponsor ? sponsor.token() : null)), [sponsor]);
	return { api, active: sponsor?.active ?? false, available: sponsor !== null };
}

/** What each of the three pages shows without an active key. */
function SponsorsOnly({ title, children }: { title: string; children: ReactNode }) {
	const theme = useAppTheme();
	const { active, available } = useWanted();
	return (
		<Screen edges={edges}>
			<TvHeading title={title} />
			{active ? children : available ? (
				<ScrollView keyboardShouldPersistTaps="handled">
					<Text style={{ color: theme.muted, fontSize: 13.5, paddingHorizontal: 16, paddingTop: 14 }}>Your zurg fetches the titles on this list. It is for sponsors.</Text>
					<SponsorKey />
				</ScrollView>
			) : <EmptyState title="Not available in this build" />}
		</Screen>
	);
}

export const WantedScreen = () => <SponsorsOnly title="Wanted"><WantedPage /></SponsorsOnly>;
export const WantedListsScreen = () => <SponsorsOnly title="Followed lists"><WantedLists /></SponsorsOnly>;
export const WantedHistoryScreen = ({ route }: NativeStackScreenProps<RootStackParamList, 'WantedHistory'>) => <SponsorsOnly title={route.params.title}><History id={route.params.id} /></SponsorsOnly>;

/** DMM web's /wanted. Quality is set in zurg, not here. */
function WantedPage() {
	const theme = useAppTheme();
	const navigation = useNavigation<Navigation>();
	const { api } = useWanted();
	const [items, setItems] = useState<WantedItem[] | null>(null);
	const [polledAt, setPolledAt] = useState<string | null>(null);
	const [error, setError] = useState('');
	const [loading, setLoading] = useState(false);
	const [query, setQuery] = useState<WantedQuery>({ kind: 'movie', search: '', status: 'all', sort: 'added' });
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [selecting, setSelecting] = useState(false);
	const [sheet, setSheet] = useState<{ title: string; detail?: string; actions: SheetAction[] } | null>(null);
	const [note, setNote] = useState('');
	const [qr, setQr] = useState(false);
	const [width, setWidth] = useState(0);
	const set = (change: Partial<WantedQuery>) => setQuery((current) => ({ ...current, ...change }));

	const load = useCallback(async () => {
		setLoading(true);
		try {
			const answer = await api.list();
			setItems(answer.items);
			setPolledAt(answer.lastPolledAt);
			setError('');
		} catch (caught) {
			setError(errorText(caught));
		} finally {
			setLoading(false);
		}
	}, [api]);
	useFocusEffect(useCallback(() => void load(), [load]));

	const shown = useMemo(() => shownItems(items ?? [], query), [items, query]);
	// Only what is on screen can be removed: a filter change never removes a title out of sight.
	const picked = shown.filter((item) => selected.has(item.imdbId));
	const read = lastRead(items ?? [], polledAt);
	const unread = items?.length ? wantedUnread({ count: items.length, since: items.map((item) => item.createdAt).sort()[0], lastPolledAt: read }) : null;
	const guide = () => (Platform.isTV ? setQr(true) : void Linking.openURL(WANTED_GUIDE_URL));

	const remove = (gone: WantedItem[]) =>
		confirmNativeAction('Remove from your wanted list?', gone.length === 1 ? gone[0].title : `${gone.length} titles. Ones a followed list added will not come back.`, () => void (async () => {
			try {
				await api.remove(gone.map((item) => item.imdbId));
				const ids = new Set(gone.map((item) => item.imdbId));
				setItems((current) => current?.filter((item) => !ids.has(item.imdbId)) ?? null);
				setSelected(new Set());
				setSelecting(false);
				ids.forEach((imdbId) => wantedChanged(imdbId, null));
			} catch (caught) {
				Alert.alert('Could not remove', errorText(caught));
			}
		})());
	const importBackup = async () => {
		try {
			const file = await (await pickerModule()).getDocumentAsync({ type: ['application/zip', '*/*'], copyToCacheDirectory: true });
			if (file.canceled) return;
			setNote('Importing…');
			const zip = bytesAsBlob(await new File(file.assets[0].uri).bytes());
			const { data } = await deflatedZipMember(zip, (name) => /^(radarr|sonarr)\.db$/i.test(name)).catch(() => {
				throw new Error('That is not a Radarr or Sonarr backup zip.');
			});
			setNote(importSummary(await api.importDatabase((data as typeof zip).bytes)));
			await load();
		} catch (caught) {
			setNote('');
			Alert.alert('Could not import', errorText(caught));
		}
	};
	const toggle = (item: WantedItem) => setSelected((current) => {
		const next = new Set(current);
		if (!next.delete(item.imdbId)) next.add(item.imdbId);
		return next;
	});
	const open = (item: WantedItem) => navigation.navigate('Title', { imdbId: item.imdbId, kind: item.kind === 'show' ? 'tv' : 'movie', title: item.title });
	const facts = (item: WantedItem) => [
		...(item.kind === 'show' ? [seasonsLabel(item)] : []),
		item.fulfilledAt ? `${item.kind === 'show' ? 'last got' : 'fetched'} ${shortDate(item.fulfilledAt)}` : `since ${shortDate(item.createdAt)}`,
		...(item.fulfilled?.upgradeTo ? [`waiting for ${item.fulfilled.upgradeTo}`] : []),
		...(item.progress?.length ? [progressLabel(item.progress)] : []),
	];
	const menu = (item: WantedItem) => setSheet({
		title: item.title,
		detail: [facts(item).join(' · '), item.fulfilled?.release].filter(Boolean).join('\n'),
		actions: [
			{ label: 'Open', onPress: () => open(item) },
			{ label: 'What zurg did', onPress: () => navigation.navigate('WantedHistory', { id: item.id, title: item.title }) },
			{ label: 'Remove', destructive: true, onPress: () => remove([item]) },
		],
	});
	const choose = <Key extends string>(title: string, options: Record<Key, [string, ...unknown[]]>, current: Key, pick: (key: Key) => void, count?: (key: Key) => number) =>
		setSheet({ title, actions: (Object.keys(options) as Key[]).map((key) => ({ label: `${options[key][0]}${count ? ` (${count(key)})` : ''}`, checked: key === current, onPress: () => pick(key) })) });

	const columns = Math.max(3, Math.floor((width - 2 * PADDING + GAP) / (MIN_CARD + GAP)));
	const cardWidth = width ? Math.floor((width - 2 * PADDING - GAP * (columns - 1)) / columns) : 0;
	const ofKind = (kind: WantedItem['kind']) => (items ?? []).filter((item) => item.kind === kind);

	return (
		<View style={{ flex: 1 }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
			<View style={{ paddingHorizontal: PADDING, paddingTop: 8, gap: 8 }}>
				{items && unread ? (
					<View style={[styles.rowBetween, { borderWidth: 1, borderColor: theme.danger, borderRadius: 10, padding: 10 }]}>
						<Text style={{ color: theme.text, fontSize: 13, flex: 1 }}>Nothing here is being fetched. {unread.never ? 'No zurg has read this list yet.' : `zurg last read it ${timeAgo(unread.lastPolledAt)}.`}</Text>
						<SmallButton label="Guide" accessibilityLabel="How to set up zurg for this list" onPress={guide} />
					</View>
				) : items ? (
					<View style={styles.rowBetween}>
						<Text style={{ color: theme.muted, fontSize: 12.5, flex: 1 }}>{read ? `zurg read it ${timeAgo(read)}` : 'No zurg has read this list yet'}</Text>
						{read ? null : <SmallButton label="Guide" accessibilityLabel="How to set up zurg for this list" onPress={guide} />}
					</View>
				) : null}
				<View style={[styles.row, { flexWrap: 'wrap' }]}>
					<FilterButton label={`Movies (${ofKind('movie').length})`} active={query.kind === 'movie'} onPress={() => set({ kind: 'movie' })} />
					<FilterButton label={`Shows (${ofKind('show').length})`} active={query.kind === 'show'} onPress={() => set({ kind: 'show' })} />
					<View style={{ flex: 1 }} />
					<IconButton icon="playlist-plus" label="Follow a list" color={theme.accent} onPress={() => navigation.navigate('WantedLists')} />
					<IconButton icon="dots-vertical" label="Wanted actions" color={theme.accent} onPress={() => setSheet({ title: 'Wanted', actions: [
						{ label: 'Refresh', onPress: () => void load() },
						...(shown.length ? [{ label: 'Select titles', onPress: () => setSelecting(true) }] : []),
						// A TV has no document picker.
						...(Platform.isTV ? [] : [{ label: 'Import a Radarr or Sonarr backup', onPress: () => void importBackup() }]),
					] })} />
				</View>
				{items?.length ? <SearchField accessibilityLabel="Search titles" value={query.search} onChangeText={(search) => set({ search })} placeholder="Search titles" /> : null}
				{items?.length ? (
					<View style={[styles.row, { flexWrap: 'wrap' }]}>
						<DropdownChip label={STATUSES[query.status][0]} active={query.status !== 'all'} onPress={() => choose('Show', STATUSES, query.status, (status) => set({ status }), (key) => ofKind(query.kind).filter(STATUSES[key][1]).length)} />
						<DropdownChip label={SORTS[query.sort][0]} active={query.sort !== 'added'} onPress={() => choose('Sort by', SORTS, query.sort, (sort) => set({ sort }))} />
					</View>
				) : null}
				{selecting ? (
					<View style={[styles.row, { flexWrap: 'wrap' }]}>
						<SmallButton label={picked.length === shown.length && shown.length ? 'Unselect all' : `Select all ${shown.length}`} onPress={() => setSelected(new Set(picked.length === shown.length ? [] : shown.map((item) => item.imdbId)))} />
						<SmallButton label={`Remove ${picked.length}`} accessibilityLabel={`Remove ${picked.length} selected`} color={theme.danger} disabled={!picked.length} onPress={() => remove(picked)} />
						<SmallButton label="Done" color={theme.muted} onPress={() => { setSelecting(false); setSelected(new Set()); }} />
					</View>
				) : null}
				{note ? <Text style={{ color: theme.text, fontSize: 13 }}>{note}</Text> : null}
			</View>
			{error ? <ErrorBanner message={`Could not load your wanted list: ${error}`} actionLabel="Retry" onAction={() => void load()} busy={loading} /> : null}
			{!items ? (error ? null : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />) : width === 0 ? null : (
				<FlatList
					key={columns}
					data={shown}
					numColumns={columns}
					keyExtractor={(item) => item.id}
					initialNumToRender={12}
					windowSize={7}
					refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} tintColor={theme.accent} />}
					columnWrapperStyle={{ gap: GAP, paddingHorizontal: PADDING }}
					contentContainerStyle={{ paddingTop: 10, paddingBottom: 24, gap: GAP }}
					ListEmptyComponent={<EmptyState title={items.length === 0 ? 'Nothing wanted yet' : ofKind(query.kind).length ? 'Nothing matches' : `No ${query.kind === 'movie' ? 'films' : 'shows'} wanted`} detail={items.length === 0 ? 'Press Want on a film or show.' : undefined} />}
					renderItem={({ item }) => {
						const chosen = selecting && selected.has(item.imdbId);
						return <PosterCard imdbId={item.imdbId} width={cardWidth} title={chosen ? `✓ ${item.title}` : item.title} detail={item.progress?.length ? progressLabel(item.progress) : facts(item).slice(item.kind === 'show' ? 1 : 0).join(' · ')} label={`${item.title}, ${facts(item).join(', ')}${chosen ? ', selected' : ''}`} dim={selecting && !chosen} onPress={() => (selecting ? toggle(item) : menu(item))} />;
					}}
				/>
			)}
			{sheet ? <ActionSheet title={sheet.title} detail={sheet.detail} actions={sheet.actions} onClose={() => setSheet(null)} /> : null}
			{qr ? <QrSheet title="Set up zurg for your wanted list" url={WANTED_GUIDE_URL} onClose={() => setQr(false)} /> : null}
		</View>
	);
}

/** The Trakt, MDBList, TMDB and Simkl lists whose titles, new ones too, become wanted. */
function WantedLists() {
	const theme = useAppTheme();
	const { api } = useWanted();
	const { trakt } = useApp();
	const mine = useTrackerLists().flatMap(({ tracker, lists }) => (tracker === (trakt as unknown) ? lists : []));
	const { data, error, loading, reload } = useRead('wanted-lists', () => api.lists());
	const [url, setUrl] = useState('');
	const [busy, setBusy] = useState('');
	const [note, setNote] = useState('');
	const [failed, setFailed] = useState('');
	/** The Simkl list DMM needs a sign-in for before it can be followed. */
	const [linking, setLinking] = useState<{ address: string; key: string } | null>(null);
	// The keyboard's Done and two quick presses come before `busy` is drawn.
	const working = useRef(false);
	const work = async (key: string, run: () => Promise<string>) => {
		if (working.current) return;
		working.current = true;
		setBusy(key);
		setNote('');
		setFailed('');
		try {
			setNote(await run());
			reload();
		} catch (caught) {
			setFailed(errorText(caught));
		} finally {
			working.current = false;
			setBusy('');
		}
	};
	const follow = (address: string, key = address, simkl?: SimklForDmm) => void work(key, async () => {
		try {
			return followSummary(await api.follow(address, simkl));
		} catch (caught) {
			if (simkl || !needsSimklLink(caught)) throw caught;
			setLinking({ address, key });
			return '';
		}
	});
	const unfollow = (list: FollowedList) => void work(list.id, async () => (await api.unfollow(list.id), `Unfollowed ${list.name}. What it added stays wanted.`));
	const suggestions = mine.flatMap((list) => {
		const address = traktListUrl(list, trakt?.account.login?.slug);
		return address && !data?.some((followed) => followed.url === address) ? [{ name: list.name, address }] : [];
	});
	return (
		<ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 24 }} refreshControl={<RefreshControl refreshing={loading && data !== null} onRefresh={reload} tintColor={theme.accent} />}>
			<View style={{ padding: PADDING, gap: 8 }}>
				<TextField accessibilityLabel="List address" value={url} onChangeText={setUrl} onSubmitEditing={() => url.trim() && follow(url.trim())} placeholder="https://trakt.tv/users/…/lists/…" autoCapitalize="none" autoCorrect={false} keyboardType="url" style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.input }]} />
				<View style={styles.rowBetween}>
					<Text style={{ color: theme.muted, fontSize: 12.5, flex: 1 }}>A public Trakt, MDBList or TMDB list or a Simkl list of yours, read again every six hours.</Text>
					<SmallButton label={busy === url.trim() && busy ? 'Reading…' : 'Follow'} disabled={Boolean(busy) || !url.trim()} onPress={() => follow(url.trim())} />
				</View>
				{suggestions.length ? <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>Your Trakt lists</Text> : null}
				<View style={[styles.row, { flexWrap: 'wrap' }]}>{suggestions.map((list) => <FilterButton key={list.address} label={busy === list.address ? 'Reading…' : list.name} accessibilityLabel={`Follow ${list.name}`} active={false} onPress={() => !busy && follow(list.address)} />)}</View>
				{note ? <Text style={{ color: theme.text, fontSize: 13 }}>{note}</Text> : null}
			</View>
			{failed || error ? <ErrorBanner message={failed || error} actionLabel={error ? 'Retry' : undefined} onAction={error ? reload : undefined} /> : null}
			{!data ? (error ? null : <ActivityIndicator color={theme.accent} />) : data.map((list) => (
				<ActionRow key={list.id} title={list.name} label={`${list.name}, ${list.count} titles`} actions={<View style={[styles.row, { gap: 6 }]}><IconButton icon="refresh" label={`Read ${list.name} again`} color={theme.accent} disabled={Boolean(busy)} onPress={() => follow(list.url, list.id)} /><IconButton icon="delete-outline" label={`Unfollow ${list.name}`} color={theme.danger} disabled={Boolean(busy)} onPress={() => unfollow(list)} /></View>}>
					<Text style={{ color: list.error ? theme.danger : theme.muted, fontSize: 12.5 }}>{[`${list.count.toLocaleString()} title${list.count === 1 ? '' : 's'}`, `${list.added.toLocaleString()} added`, list.error ?? (busy === list.id ? 'working…' : list.syncedAt ? `read ${timeAgo(list.syncedAt)}` : 'not read yet')].join(' · ')}</Text>
				</ActionRow>
			))}
			{linking ? <SimklForDmmSheet onClose={() => setLinking(null)} key={linking.address} onLinked={(simkl) => (setLinking(null), follow(linking.address, linking.key, simkl))} /> : null}
		</ScrollView>
	);
}

/** What zurg reported for one title: a show's episodes held and missing, then what it grabbed or turned down. */
function History({ id }: { id: string }) {
	const theme = useAppTheme();
	const { api } = useWanted();
	const { data, error, loading, reload } = useRead(`wanted-history:${id}`, () => api.history(id));
	const muted = { color: theme.muted, fontSize: 12.5 } as const;
	if (!data) return error ? <ErrorBanner message={error} actionLabel="Retry" onAction={reload} busy={loading} /> : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />;
	return (
		<FlatList
			data={data.events}
			keyExtractor={(event, index) => `${event.at}-${index}`}
			refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} tintColor={theme.accent} />}
			contentContainerStyle={{ paddingBottom: 24 }}
			ListHeaderComponent={<>{data.seasons.map((season) => (
				<ActionRow key={season.season} title={`Season ${season.season} · ${season.have.length}/${season.have.length + season.missing.length}`} label={`Season ${season.season}, ${season.have.length} of ${season.have.length + season.missing.length}`}>
					{season.missing.length ? <Text style={{ color: theme.danger, fontSize: 12.5 }}>Missing: {episodeRanges(season.missing)}</Text> : null}
					{season.have.length ? <Text style={muted}>Have: {episodeRanges(season.have)}</Text> : null}
				</ActionRow>
			))}</>}
			ListEmptyComponent={<EmptyState title="Nothing reported yet" detail="It needs a zurg that sends its history." />}
			renderItem={({ item: event }) => {
				const where = event.season === undefined ? '' : event.episode !== undefined && !event.pack ? episodeCode(event.season, event.episode) : `Season ${event.season}`;
				const kind = KIND_WORDS[event.kind] ?? event.kind;
				return (
					<ActionRow title={event.release || where || kind} label={[kind, where, event.release].filter(Boolean).join(', ')}>
						<View style={[styles.row, { flexWrap: 'wrap', gap: 6 }]}>
							<Tag label={kind} color={event.kind === 'grabbed' ? theme.accent : event.kind === 'removed' ? theme.danger : undefined} />
							<Text style={muted}>{[event.release ? where : '', event.release ? (event.torrent ? 'Torrent' : 'NZB') : '', event.resolution, new Date(event.at).toLocaleString()].filter(Boolean).join(' · ')}</Text>
						</View>
						{event.reason || event.detail ? <Text style={muted}>{[event.reason && (REASON_WORDS[event.reason] ?? event.reason), event.detail].filter(Boolean).join(': ')}</Text> : null}
					</ActionRow>
				);
			}}
		/>
	);
}

/**
 * DMM web's Want button: a film, a whole show, or with `season` that season beside the others. `seasons`, the show's
 * numbers, adds a button that picks among them. Without an active key
 * the title's one button opens Wanted, which says what it needs; a season's shows nothing.
 */
export function WantedButton({ imdbId, kind, title, season, seasons = [] }: { imdbId: string; kind: 'movie' | 'tv'; title: string; season?: number; seasons?: readonly number[] }) {
	const navigation = useNavigation<Navigation>();
	const { api, active, available } = useWanted();
	const [item, setItem] = useState<WantedItem | null>(null);
	const [ready, setReady] = useState(false);
	const [busy, setBusy] = useState(false);
	const [picking, setPicking] = useState(false);
	const type = kind === 'tv' ? 'show' : 'movie';
	useEffect(() => {
		if (!active) return;
		let current = true;
		setReady(false);
		api.one(imdbId).then((found) => current && (setItem(found), setReady(true)), () => undefined);
		const stop = onWantedChange((changed, next) => changed === imdbId && (setItem(next), setReady(true)));
		return () => {
			current = false;
			stop();
		};
	}, [active, api, imdbId]);
	if (!available) return null;
	if (!active) return season === undefined ? <SmallButton icon="bookmark-plus-outline" label="Want" onPress={() => navigation.navigate('Wanted')} /> : null;
	const wanted = isWanted(item, type, season);
	const press = async (target = season) => {
		setBusy(true);
		try {
			// Pressed before the title's own state was read: what is already wanted is kept, never replaced or taken off.
			const now = ready ? item : await api.one(imdbId);
			if (!ready && isWanted(now, type, target)) return wantedChanged(imdbId, now);
			wantedChanged(imdbId, await api.change({ imdbId, kind: type, title }, toggled(now, type, target)));
		} catch (caught) {
			Alert.alert('Could not update your wanted list', errorText(caught));
		} finally {
			setBusy(false);
		}
	};
	const numbered = type === 'show' && season === undefined ? seasons.filter((number) => number > 0) : [];
	const chosen = numbered.filter((number) => isWanted(item, type, number));
	return (
		<>
			<SmallButton icon={wanted ? 'bookmark-check' : 'bookmark-plus-outline'} label={wantLabel(wanted, type, season)} active={wanted} disabled={busy || !title} onPress={() => void press()} />
			{numbered.length > 1 ? <SmallButton label={chosen.length && !wanted ? `Wanted: ${seasonRange(chosen)}` : 'Seasons'} accessibilityLabel="Choose wanted seasons" active={chosen.length > 0 && !wanted} disabled={busy || !title || !ready} onPress={() => setPicking(true)} /> : null}
			{picking ? <ActionSheet title="Wanted seasons" actions={numbered.map((number) => ({ label: `Season ${number}`, checked: chosen.includes(number), onPress: () => void press(number) }))} onClose={() => setPicking(false)} /> : null}
		</>
	);
}

/** DMM web's "Follow with Want" on a Simkl list: its titles, new ones too, become wanted. Without an active key it opens Wanted. */
export function FollowSimklList({ owner, id }: { owner: number; id: number }) {
	const navigation = useNavigation<Navigation>();
	const { browserState } = useApp();
	const { api, active, available } = useWanted();
	const [busy, setBusy] = useState(false);
	const [linking, setLinking] = useState(false);
	if (!available) return null;
	const onDmm = async () => Linking.openURL(await dmmPageUrl('/simkl/mylists', await browserState()));
	const follow = async (simkl?: SimklForDmm) => {
		setBusy(true);
		try {
			Alert.alert('Followed', followSummary(await api.follow(simklListUrl(owner, id), simkl)));
		} catch (caught) {
			if (!simkl && needsSimklLink(caught)) return setLinking(true);
			if (simkl || !needsSimklOnDmm(caught)) return Alert.alert('Could not follow', errorText(caught));
			Alert.alert('Follow it on DMM web', "DMM reads a Simkl list with a Simkl sign-in made on its site. Sign in to Simkl at debridmediamanager.com/simkl/mylists and follow the list there.", Platform.isTV ? undefined : [
				{ text: 'Not now', style: 'cancel' },
				{ text: 'Open on DMM', onPress: () => void onDmm().catch((error) => Alert.alert('Could not open DMM', errorText(error))) },
			]);
		} finally {
			setBusy(false);
		}
	};
	return (
		<>
			<SmallButton icon="bookmark-plus-outline" label={busy ? 'Reading…' : 'Follow with Want'} onPress={() => (!active ? navigation.navigate('Wanted') : busy ? undefined : void follow())} />
			{linking ? <SimklForDmmSheet onClose={() => setLinking(false)} onLinked={(simkl) => (setLinking(false), void follow(simkl))} /> : null}
		</>
	);
}

const bannerStore = documentStore('wanted-banner-v1.json');
/** Home stays open for days: its warning is asked for again when it comes back into view, at most this often. */
const ASK_EVERY_MS = 3600 * 1000;

/** On Home, for a sponsor whose wanted list no zurg has read for a day. Dismissed for a week. */
export function WantedUnreadBanner() {
	const theme = useAppTheme();
	const navigation = useNavigation<Navigation>();
	const { api, active } = useWanted();
	const [unread, setUnread] = useState<WantedUnread | null>(null);
	const [qr, setQr] = useState(false);
	const asked = useRef(0);
	useFocusEffect(useCallback(() => {
		if (!active || Date.now() - asked.current < ASK_EVERY_MS) return;
		asked.current = Date.now();
		void unreadWarning(api, bannerStore).then(setUnread);
	}, [active, api]));
	if (!active || !unread) return null;
	const dismiss = () => {
		setUnread(null);
		void bannerStore.write(String(Date.now())).catch(() => undefined);
	};
	return (
		<View accessibilityRole="alert" style={{ marginHorizontal: PADDING, marginVertical: 6, borderWidth: 1, borderColor: theme.danger, borderRadius: 10, padding: 10, gap: 6 }}>
			<Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '700' }}>Nothing on your wanted list is being fetched</Text>
			<Text style={{ color: theme.muted, fontSize: 12.5 }}>{unread.never ? 'No zurg has read your wanted list yet. Titles you want are only fetched by a zurg with your DMM API key.' : `Your zurg last read your wanted list ${timeAgo(unread.lastPolledAt)}. Check that it is running and still has your DMM API key.`}</Text>
			<View style={[styles.row, { flexWrap: 'wrap' }]}>
				<SmallButton label="Guide" accessibilityLabel="How to set up zurg for this list" onPress={() => (Platform.isTV ? setQr(true) : void Linking.openURL(WANTED_GUIDE_URL))} />
				<SmallButton label="Wanted" accessibilityLabel="Open your wanted list" onPress={() => navigation.navigate('Wanted')} />
				<SmallButton label="Dismiss" accessibilityLabel="Dismiss wanted list warning" color={theme.muted} onPress={dismiss} />
			</View>
			{qr ? <QrSheet title="Set up zurg for your wanted list" url={WANTED_GUIDE_URL} detail="Scan to open the guide on your phone." onClose={() => setQr(false)} /> : null}
		</View>
	);
}
