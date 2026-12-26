import { useCallback, useDeferredValue, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, FlatList, Platform, ScrollView, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useApp } from '../AppContext';
import { formatBytes } from '../core';
import { errorText, LoginChanged } from '../dmmCall';
import type { EasynewsResult } from '../easynews';
import type { RootStackParamList } from '../navigation';
import { openFileLink, playsBuiltIn } from '../player';
import { pickFolder, saveText, withCacheFile } from '../saveFiles';
import { appTokenHeaders } from '../searchToken';
import { readValue } from '../sync';
import { useAppTheme } from '../theme';
import { ActionSheet, DropdownChip, EmptyState, ErrorBanner, FilterButton, Pressable, SearchField, styles, type SheetAction } from '../ui';
import { checkTorBox, cleanNzb, searchUsenet, sendUsenetToRd, takesUsenet, torBoxPlan, usenetTransfers, type UsenetResult } from '../usenet';
import type { ReleaseTarget } from '../releaseSearch';
import { seasonChips } from '../releaseView';
import { hasTerm, markPacks, orderReleases, releasesOf, releaseSelects, resolutionChips, titleTerms, toggleTerm, zurgState } from '../usenetView';
import { withRelease } from '../web/utils/releaseTokens';
import { createTvEpisodeReader, firstUnairedEpisode, type TvEpisodeFilter } from '../web/utils/tvEpisodes';
import { toggleResolutionToken } from '../web/utils/resolutionTokens';
import { filterReleases, mergeReleases, type UsenetRelease } from '../web/utils/usenetMerge';
import { onWantedChange, wantedApi, wantedChanged, type WantedItem } from '../wanted';
import { webPrefs } from '../webPrefs';
import { timeAgo } from '../web/utils/timeAgo';
import { useCast } from './castParts';
import { PADDING, useKeys } from './dmmParts';
import { useRead } from './ExploreScreen';

const SENT = { started: 'Transfer started', joined: 'Joined a running transfer', held: 'In your Real-Debrid library' } as const;

type Aired = { season_number: number; episode_number: number } | null;
interface Props {
	target: { imdbId: string; season?: number; title: string; year?: string; countries?: string[] };
	/** A show's season, whose postings are read by episode. */
	show?: Extract<ReleaseTarget, { kind: 'season' }>;
	airs?: { next_episode_to_air?: Aired; last_episode_to_air?: Aired };
	/** The episode the page was opened on. */
	episode?: number;
	onTransfers: () => void;
}

/** DMM web's Usenet tab. DMM's indexers list the postings; Real-Debrid gets one through DMM, TorBox from this device. */
export function UsenetReleases({ target, show, airs, episode, onTransfers }: Props) {
	const theme = useAppTheme();
	const { addFile, browserState, easynews, loginScope, providerToken, sponsor } = useApp();
	const isSponsor = Boolean(sponsor?.apiKey);
	const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
	const { read, sponsorToken, hasRd, hasTb } = useKeys();
	const [query, setQuery] = useState('');
	const typed = useDeferredValue(query);
	const [part, setPart] = useState<TvEpisodeFilter | null>(episode ?? null);
	const [bestFirst, setBestFirst] = useState(true);
	useSyncExternalStore(webPrefs.subscribe, webPrefs.getVersion);
	const bestMatch = webPrefs.get('bestMatch').trim();
	const [busy, setBusy] = useState<Record<string, string>>({});
	const [sent, setSent] = useState<Record<string, string>>({});
	const [sheet, setSheet] = useState<{ title: string; detail?: string; actions: SheetAction[] } | null>(null);
	const { data, error, loading, reload } = useRead(`usenet:${target.imdbId}:${target.season ?? ''}`, () => searchUsenet(target, appTokenHeaders));
	const { cast } = useCast();
	const kind = target.season === undefined ? 'movie' as const : 'show' as const;
	// The person's own Easynews, beside DMM's indexers: one failing leaves the other's rows.
	const own = useRead(`easynews:${easynews?.username ?? ''}:${target.imdbId}:${target.season ?? ''}`, async () => (easynews?.username ? easynews.search({ title: target.title, year: target.year, seasonNum: target.season, countries: target.countries }) : []));
	const [known, setKnown] = useState<Awaited<ReturnType<typeof usenetTransfers>>>(new Map());
	useEffect(() => {
		if (!data?.length) return;
		let current = true;
		void read().then(({ rd, send }) => usenetTransfers(data.map((row) => row.id), rd, send)).then((rows) => current && setKnown(rows), () => undefined);
		return () => {
			current = false;
		};
	}, [data, read]);
	const [wanted, setWanted] = useState<WantedItem | null>(null);
	const [takes, setTakes] = useState<string[] | null>(null);
	const showsZurg = isSponsor && Boolean(easynews?.sendsToZurg);
	const asksZurg = showsZurg && Boolean(own.data?.length);
	useEffect(() => {
		if (!asksZurg) return;
		let current = true;
		let changed = false;
		const stop = onWantedChange((imdbId, item) => {
			if (imdbId !== target.imdbId) return;
			changed = true;
			setWanted(item);
		});
		// The whole list, as DMM web reads it: the answer for one title does not say what zurg takes. Unread, a send is still offered.
		void wantedApi(sponsorToken).list().then((list) => {
			if (!current) return;
			setTakes(list.takes);
			// A send made meanwhile is newer than this answer.
			if (!changed) setWanted(list.items.find(({ imdbId }) => imdbId === target.imdbId) ?? null);
		}, () => undefined);
		return () => {
			current = false;
			stop();
		};
	}, [asksZurg, sponsorToken, target.imdbId]);
	const [tbPlan, setTbPlan] = useState<number | null>(null);
	// On focus: another TorBox account may have been switched to in Accounts meanwhile.
	useFocusEffect(
		useCallback(() => {
			if (!hasTb) return;
			let current = true;
			void providerToken('tb').then((key) => torBoxPlan(key)).then((plan) => current && setTbPlan(plan), () => undefined);
			return () => {
				current = false;
			};
		}, [hasTb, providerToken])
	);
	const reader = useMemo(() => (show ? createTvEpisodeReader(show) : null), [show]);
	const all = useMemo(() => orderReleases(mergeReleases(markPacks(data ?? [], reader), own.data ?? []), bestFirst ? bestMatch : ''), [bestFirst, bestMatch, data, own.data, reader]);
	// Counted before the text filter, so typing never changes a chip.
	const chips = useMemo(() => (show && reader && all.length ? seasonChips(all.map((row) => row.title), reader, show.episodeCounts[show.season] ?? 0, firstUnairedEpisode(show.season, airs?.next_episode_to_air, airs?.last_episode_to_air)) : []), [airs, all, reader, show]);
	const listed = useMemo(() => releasesOf(all, part, reader), [all, part, reader]);
	const rowsFor = useCallback((text: string) => filterReleases(text, listed), [listed]);
	const rows = useMemo(() => rowsFor(typed), [rowsFor, typed]);
	const resolutions = useMemo(() => resolutionChips(typed, rowsFor), [rowsFor, typed]);
	const selects = useMemo(() => releaseSelects(typed, rowsFor), [rowsFor, typed]);
	const words = useMemo(() => titleTerms(target.title, target.season, target.year), [target.season, target.title, target.year]);
	const searched = Boolean(data || own.data?.length);

	const working = async (row: { key: string }, label: string, work: () => Promise<string>) => {
		setBusy((all) => ({ ...all, [row.key]: label }));
		try {
			const outcome = await work();
			setSent((all) => ({ ...all, [row.key]: outcome }));
		} catch (caught) {
			Alert.alert('Usenet', errorText(caught));
		} finally {
			setBusy(({ [row.key]: _done, ...rest }) => rest);
		}
	};
	const toRd = async (row: UsenetResult) => {
		const { rd, send } = await read();
		if (!rd) throw new Error('Connect Real-Debrid in Accounts first.');
		const state = await browserState();
		const [clientId, clientSecret, refreshToken] = ['rd:clientId', 'rd:clientSecret', 'rd:refreshToken'].map((key) => readValue(state[key]));
		// The queue runs for hours; Real-Debrid's own login outlives the key sent with it.
		const oauth = clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
		const returnPath = target.season === undefined ? `/movie/${target.imdbId}` : `/show/${target.imdbId}/${target.season}`;
		return SENT[await sendUsenetToRd({ id: row.id, title: row.title, imdbId: target.imdbId, rdKey: rd, oauth, returnPath }, await sponsorToken(), send)];
	};
	const toTorBox = async (row: UsenetResult) => {
		const still = loginScope('tb');
		await checkTorBox(await providerToken('tb'));
		const nzb = await cleanNzb(row, appTokenHeaders);
		if (!still()) throw new LoginChanged();
		await withCacheFile(nzb.name, (file) => file.write(nzb.text), (file) => addFile('tb', { uri: file.uri, name: nzb.name }));
		return 'Sent to TorBox';
	};
	const play = async (file: EasynewsResult) => {
		const url = await easynews!.link(file, { imdbId: target.imdbId, kind });
		const name = `${file.title.replace(/\.(mkv|mp4|avi|m4v|ts|webm)$/i, '')}.${/\.(\w+)\//.exec(file.path)?.[1] ?? 'mkv'}`;
		// Not in any library: `demo` keeps its position out of the history that names library copies.
		if (await playsBuiltIn(name)) navigation.navigate('Player', { url, fileId: file.path, item: { demo: true, id: `en:${file.path}`, provider: 'rd', title: file.title, filename: name, hash: '', size: file.size, progress: 100, status: 'finished', serviceStatus: 'Easynews', added: '', files: [{ id: file.path, name, size: file.size }] } });
		else await openFileLink(url, name);
		return '';
	};
	const toZurg = async (file: EasynewsResult) => {
		const token = await sponsorToken();
		if (!token) throw new Error('Sending to zurg is for sponsors.');
		const item = await easynews!.sendToZurg(file, { imdbId: target.imdbId, kind, title: target.title }, token);
		if (!item) return 'Sent to zurg';
		wantedChanged(target.imdbId, item);
		return '';
	};
	const save = async ({ indexer, easynews: file }: UsenetRelease) => {
		const folder = await pickFolder();
		if (!folder) return '';
		const nzb = indexer ? await cleanNzb(indexer, appTokenHeaders) : await easynews!.nzb(file!, { imdbId: target.imdbId, kind });
		await saveText(folder, nzb.name, nzb.text);
		return 'NZB saved';
	};
	const stateOf = (row: UsenetRelease): string => {
		if (busy[row.key]) return busy[row.key];
		return [sent[row.key] || transferOf(row), row.easynews && showsZurg ? zurgState(row.easynews.path, wanted, takes, kind).line : ''].filter(Boolean).join(' · ');
	};
	const transferOf = (row: UsenetRelease): string => {
		const transfer = row.indexer && known.get(row.indexer.id);
		if (!transfer) return '';
		if (transfer.status === 'completed') return 'Already fetched: sending adds it at once';
		if (transfer.status === 'failed') return `Failed before${transfer.error ? `: ${transfer.error}` : ''}`;
		return transfer.yours ? 'On its way to you' : 'Being fetched: sending joins it';
	};
	const open = (row: UsenetRelease) => {
		const actions: SheetAction[] = [];
		const { indexer, easynews: file } = row;
		if (file) actions.push({ label: 'Play from Easynews', onPress: () => void working(row, 'Opening…', () => play(file)) });
		if (hasRd && indexer) actions.push({ label: 'Send to Real-Debrid', onPress: () => void working(row, 'Sending…', () => toRd(indexer)) });
		if (hasTb && indexer && takesUsenet(tbPlan)) actions.push({ label: `Send to TorBox${tbPlan === null ? ' (Pro plan)' : ''}`, onPress: () => void working(row, 'Sending…', () => toTorBox(indexer)) });
		if (file) actions.push({ label: 'Cast to Stremio', onPress: () => void working(row, 'Casting…', async () => { await cast({ easynews: { imdbId: target.imdbId, kind: kind === 'movie' ? 'movie' : 'tv', path: file.path, size: file.size } }); return ''; }) });
		if (file && showsZurg) {
			const { label, refusal } = zurgState(file.path, wanted, takes, kind);
			// Explained when pressed: a remote cannot focus a button that is off.
			actions.push({ label, onPress: () => (refusal ? Alert.alert('Send to zurg', refusal) : void working(row, 'Sending…', () => toZurg(file))) });
		}
		if (!Platform.isTV) actions.push({ label: 'Save the NZB', onPress: () => void working(row, 'Cleaning the NZB…', () => save(row)) });
		if (hasRd && indexer) actions.push({ label: 'Open Transfers', onPress: onTransfers });
		// A TV saves no files, so without one of these there is nothing it can do with a posting.
		if (!actions.length) return Alert.alert(row.title, 'Sending a posting needs Real-Debrid, or TorBox on its Pro plan. Connect one in Accounts, or save the NZB on your phone.');
		setSheet({ title: row.title, detail: formatBytes(row.size), actions });
	};

	return (
		<>
			<FlatList
				data={rows}
				keyExtractor={(row) => row.key}
				keyboardShouldPersistTaps="handled"
				contentContainerStyle={{ paddingBottom: 24 }}
				ListHeaderComponent={
					<View style={{ gap: 10, paddingVertical: PADDING }}>
						{chips.length ? (
							<ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: PADDING }}>
								{chips.map((chip) => (
									<View key={String(chip.part)} style={{ opacity: chip.empty && chip.part !== part ? 0.45 : 1 }}>
										<FilterButton label={chip.count ? `${chip.label} ${chip.count}` : chip.label} accessibilityLabel={`${chip.label}${chip.count === undefined ? '' : `, ${chip.count} postings`}${chip.unaired ? ', not aired yet' : ''}`} active={chip.part === part} onPress={() => setPart(chip.part === part ? null : (chip.part as TvEpisodeFilter | null))} />
									</View>
								))}
							</ScrollView>
						) : null}
						<View style={{ paddingHorizontal: PADDING }}><SearchField accessibilityLabel="Filter postings" placeholder="Filter: 1080p, hevc, -cam" value={query} onChangeText={(text) => setQuery(text.toLowerCase())} /></View>
						{all.length ? (
							<ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingHorizontal: PADDING }}>
								{bestMatch ? <FilterButton label="Best match" active={bestFirst} onPress={() => setBestFirst(!bestFirst)} /> : null}
								{resolutions.map(({ resolution, active, count }) => <FilterButton key={resolution} label={`${resolution} ${count}`} accessibilityLabel={`${resolution}, ${count} postings`} active={active} onPress={() => setQuery(toggleResolutionToken(query, resolution))} />)}
								{selects.map(({ kind, label, chosen, options }) => (
									<DropdownChip key={kind} label={chosen ? `${label}: ${chosen}` : label} active={Boolean(chosen)} onPress={() => setSheet({ title: label, actions: [{ label: 'Any', checked: !chosen, onPress: () => setQuery(withRelease(query, kind, '')) }, ...options.map((option) => ({ label: `${option.label} (${option.count})`, checked: option.value === chosen, onPress: () => setQuery(withRelease(query, kind, option.value)) }))] })} />
								))}
								{words.map(({ label, term }) => <FilterButton key={label} label={label} accessibilityLabel={`Filter by ${label}`} active={hasTerm(query, term)} onPress={() => setQuery(toggleTerm(query, term))} />)}
							</ScrollView>
						) : null}
						{searched ? <Text accessibilityLiveRegion="polite" style={{ paddingHorizontal: PADDING, color: theme.muted, fontSize: 12.5 }}>{rows.length} of {all.length} Usenet postings</Text> : null}
						{error ? <ErrorBanner message={error} actionLabel="Retry" onAction={reload} busy={loading} /> : null}
						{own.error ? <ErrorBanner message={`Easynews: ${own.error}`} actionLabel="Retry" onAction={own.reload} busy={own.loading} /> : null}
					</View>
				}
				ListEmptyComponent={searched ? <EmptyState title={all.length ? 'No posting matches' : 'Nothing on Usenet'} detail={all.length ? (listed.length ? 'Clear the filter.' : 'Pick another episode.') : 'DMM’s indexers list no posting of this title.'} /> : error ? undefined : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />}
				renderItem={({ item }) => {
					const state = stateOf(item);
					const facts = [formatBytes(item.size), item.isPack ? 'Season pack' : '', item.indexer?.pubDate ? timeAgo(item.indexer.pubDate) : '', item.easynews ? (item.indexer ? 'Also on Easynews' : 'Easynews') : ''].filter(Boolean).join(' · ');
					return (
						<Pressable accessibilityRole="button" accessibilityLabel={[item.title, facts, state].filter(Boolean).join(', ')} disabled={Boolean(busy[item.key])} onPress={() => open(item)} style={({ pressed, focused }) => ({ gap: 4, paddingHorizontal: PADDING, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: theme.border, backgroundColor: pressed || focused ? theme.surface : 'transparent' })}>
							<Text numberOfLines={3} style={{ color: theme.text, fontSize: 14, lineHeight: 19 }}>{item.title}</Text>
							<Text style={{ color: theme.muted, fontSize: 12.5 }}>{facts}</Text>
							{state ? <Text numberOfLines={2} style={{ color: theme.accent, fontSize: 12.5 }}>{state}</Text> : null}
						</Pressable>
					);
				}}
			/>
			{sheet ? <ActionSheet {...sheet} onClose={() => setSheet(null)} /> : null}
		</>
	);
}
