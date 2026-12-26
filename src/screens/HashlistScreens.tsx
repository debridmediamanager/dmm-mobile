import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, ScrollView, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { addRuns, RUN_BUSY } from '../addRuns';
import { useApp } from '../AppContext';
import { clearedToAdd } from '../programGuard';
import { confirmNativeAction } from '../confirmAction';
import { formatBytes } from '../core';
import { describeRows, fetchListNames, fetchListPage, filterRows, groupRows, openHashlist, parseHashlistLink, probes, recordedAsCached, type HashlistFilter, type HashlistRow } from '../hashlists';
import { searchToken } from '../searchToken';
import { PROVIDER_META, PROVIDERS, type ProviderId } from '../model';
import type { RootStackParamList } from '../navigation';
import { STOPPED } from '../session';
import type { AddEntry } from '../share';
import { useAppTheme } from '../theme';
import { askDmm, type Identification, postJson } from '../titles';
import { magnetForHash } from '../validation';
import { ActionSheet, DropdownChip, EmptyState, ErrorBanner, FillList, FilterButton, Icon, IconButton, Pressable, Screen, SearchField, styles, TextField, type SheetAction } from '../ui';
import { useRead } from './ExploreScreen';
import { TvHeading } from './ListsScreen';
import { whileSame } from '../dmmCall';

const edges: Array<'top' | 'bottom'> = Platform.isTV ? ['top', 'bottom'] : ['bottom'];
const PADDING = 12;

let names: Promise<string[]> | null = null;
/** Read once a session: there are thousands, and a new one shows next time. */
const listNames = (): Promise<string[]> =>
	(names ??= fetchListNames().catch((error) => {
		names = null;
		throw error;
	}));
const other = (count: number, current: number): number => (count < 2 ? 0 : (current + 1 + Math.floor(Math.random() * (count - 1))) % count);

/** DMM web's /hashlists: any published list, or a shared one by its link. */
export function HashlistsScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Hashlists'>) {
	const theme = useAppTheme();
	const [link, setLink] = useState('');
	const { data, error, loading, reload } = useRead('names', listNames);
	const parsed = parseHashlistLink(link);
	return (
		<Screen edges={edges}>
			<TvHeading title="Hash lists" />
			{error ? <ErrorBanner message={error} actionLabel="Retry" onAction={reload} busy={loading} /> : null}
			<ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: PADDING, gap: 12 }}>
				{/* Not `disabled` while the names load, nor said to be (Android then disables the view): a remote's focus would go to the text field below. */}
				<Pressable hasTVPreferredFocus={Platform.isTV} accessibilityRole="button" accessibilityLabel="Random list" onPress={() => data?.length && navigation.navigate('Hashlist', { page: data[other(data.length, -1)] })} style={[styles.primaryButton, { backgroundColor: theme.accent, flexDirection: 'row', gap: 6, alignSelf: 'flex-start', opacity: data?.length ? 1 : 0.55 }]}>
					<Icon name="shuffle-variant" size={18} color={theme.onAccent} />
					<Text style={[styles.primaryButtonText, { color: theme.onAccent }]}>Random list</Text>
				</Pressable>
				<Text style={{ color: theme.muted, fontSize: 12.5 }}>{data ? `${data.length.toLocaleString()} published` : loading ? 'Loading…' : ''}</Text>
				<TextField accessibilityLabel="Hash list link" value={link} onChangeText={setLink} placeholder="Or paste a hash list link" autoCapitalize="none" autoCorrect={false} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.input }]} placeholderTextColor={theme.muted} />
				{link.trim() ? (
					<Pressable accessibilityRole="button" accessibilityLabel="Open list" disabled={!parsed} onPress={() => navigation.navigate('Hashlist', parsed!)} style={[styles.outlineButton, { borderColor: theme.accent, alignSelf: 'flex-start', opacity: parsed ? 1 : 0.55 }]}>
						<Text style={[styles.outlineButtonText, { color: theme.accent }]}>{parsed ? 'Open list' : 'Not a hash list link'}</Text>
					</Pressable>
				) : null}
			</ScrollView>
		</Screen>
	);
}

const KINDS: [HashlistFilter['kind'], string][] = [['all', 'Any type'], ['movie', 'Movies'], ['tv', 'Shows']];
const SORTS: [HashlistFilter['sort'], string][] = [['title', 'Title'], ['largest', 'Largest'], ['smallest', 'Smallest'], ['list', 'List order']];
const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
const NOBODY: ReadonlySet<string> = new Set();

/** DMM web's /hashlist: a shared list's releases, filtered and added one by one or together. */
export function HashlistScreen({ route, navigation }: NativeStackScreenProps<RootStackParamList, 'Hashlist'>) {
	const theme = useAppTheme();
	const { snapshot, addMany, cachedHashes, loginScope, providerToken, sponsor, titleIdentity, searchLogins } = useApp();
	searchToken.identities = searchLogins.identities;
	const { fragment, page } = route.params;
	const key = page ?? fragment ?? '';
	const { data: list, error, loading, reload } = useRead(key, async () => openHashlist(fragment ?? (await fetchListPage(page!))));
	const [rows, setRows] = useState<HashlistRow[]>([]);
	const [reading, setReading] = useState(true);
	const [unread, setUnread] = useState('');
	const [all, setAll] = useState<string[]>([]);
	const [cachedBy, setCachedBy] = useState<Partial<Record<ProviderId, ReadonlySet<string>>>>({});
	const [fakes, setFakes] = useState<ReadonlySet<string>>(NOBODY);
	const [programs, setPrograms] = useState<Readonly<Record<string, string>>>({});
	const [refused, setRefused] = useState<Partial<Record<ProviderId, string>>>({});
	const [named, setNamed] = useState<Record<string, Identification>>({});
	const [query, setQuery] = useState('');
	const [settled, setSettled] = useState('');
	const [filter, setFilter] = useState<Pick<HashlistFilter, 'kind' | 'packsOnly' | 'perTitle' | 'sort' | 'titleKey'>>({ kind: 'all', packsOnly: false, perTitle: false, sort: 'title', titleKey: null });
	const [cachedOnly, setCachedOnly] = useState(true);
	const [selected, setSelected] = useState<ReadonlySet<string>>(NOBODY);
	const [sheet, setSheet] = useState<{ title: string; detail?: string; actions: SheetAction[] } | null>(null);
	const [progress, setProgress] = useState('');
	const stop = useRef<AbortController | null>(null);
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			stop.current?.abort();
		};
	}, []);
	const connected = PROVIDERS.filter((provider) => snapshot.connected[provider]);
	const library = useMemo(() => new Set(snapshot.items.map((item) => `${item.provider}:${item.hash.toLowerCase()}`)), [snapshot.items]);
	// What the library held when the list opened: a release added here stays on screen, marked.
	const latest = useRef(snapshot.items);
	latest.current = snapshot.items;
	const asked = useRef(new Set<string>());
	const [held, setHeld] = useState<ReadonlySet<string>>(NOBODY);

	useEffect(() => navigation.setOptions({ title: list?.title ?? 'Hash list' }), [list?.title, navigation]);
	useEffect(() => {
		if (page) void listNames().then((found) => mounted.current && setAll(found), () => undefined);
	}, [page]);
	useEffect(() => {
		const timer = setTimeout(() => setSettled(query), 200);
		return () => clearTimeout(timer);
	}, [query]);

	useEffect(() => {
		let over = false;
		setRows([]);
		setCachedBy({});
		setFakes(NOBODY);
		setPrograms({});
		setRefused({});
		setNamed({});
		setSelected(NOBODY);
		setReading(true);
		setUnread('');
		asked.current.clear();
		if (!list) return;
		setHeld(new Set(latest.current.map((item) => item.hash.toLowerCase())));
		void describeRows(list.torrents, (partial) => !over && setRows(partial), () => over)
			.then((done) => !over && setRows(done), (caught: unknown) => !over && setUnread(caught instanceof Error ? caught.message : String(caught)))
			.then(() => !over && setReading(false));
		return () => void (over = true);
	}, [list]);

	// Each provider once per list: those that say what they hold directly, the rest from what DMM has recorded.
	const connectedKey = connected.join();
	useEffect(() => {
		if (!list?.torrents.length) return;
		const hashes = list.torrents.map((row) => row.hash);
		for (const provider of connectedKey.split(',').filter(Boolean) as ProviderId[]) {
			const once = `${key}:${provider}`;
			if (asked.current.has(once)) continue;
			asked.current.add(once);
			const check = probes(provider)
				? cachedHashes(provider, hashes)
				: (async () => ({ cached: await recordedAsCached(provider as 'rd' | 'ad' | 'dl', hashes, (await sponsor?.token()) ?? null, whileSame(loginScope('dmm'), fetch)), fakes: [], programs: undefined }))();
			check.then(
				(found) => {
					if (!mounted.current || latestKey.current !== key) return;
					setCachedBy((current) => ({ ...current, [provider]: new Set(found.cached) }));
					if (found.fakes.length) setFakes((current) => new Set([...current, ...found.fakes]));
					if (found.programs) setPrograms((current) => ({ ...current, ...found.programs }));
				},
				(caught: unknown) => {
					asked.current.delete(once);
					if (mounted.current && latestKey.current === key) setRefused((current) => ({ ...current, [provider]: caught instanceof Error ? caught.message : String(caught) }));
				}
			);
		}
	}, [cachedHashes, connectedKey, key, list, loginScope, sponsor]);
	const latestKey = useRef(key);
	latestKey.current = key;

	// Names: DMM's stored answers for the whole list, then its identifier for the rows on screen.
	const found = useCallback((answers: Map<string, Identification | null>) => {
		if (!mounted.current) return;
		setNamed((current) => ({ ...current, ...Object.fromEntries([...answers].flatMap(([id, answer]) => (answer ? [[id.split('|')[0], answer]] : []))) }));
	}, []);
	useEffect(() => {
		const identity = titleIdentity();
		if (list && identity) void askDmm(list.torrents, identity, found, whileSame(loginScope(identity.service), postJson), undefined, true).catch(() => undefined);
	}, [found, list, loginScope, titleIdentity]);
	const askedNames = useRef(new Set<string>());
	const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
	const onViewable = useRef(({ viewableItems }: { viewableItems: { item: HashlistRow }[] }) => {
		if (settle.current) clearTimeout(settle.current);
		settle.current = setTimeout(() => {
			const identity = identityNow.current();
			const todo = viewableItems.map(({ item }) => item).filter((row) => row && !namedNow.current[row.hash] && !askedNames.current.has(row.hash));
			if (!identity || !todo.length || !mounted.current) return;
			todo.forEach((row) => askedNames.current.add(row.hash));
			void askDmm(todo, identity, found, whileSame(loginScope(identity.service), postJson)).catch(() => undefined);
		}, 1000);
	}).current;
	useEffect(() => () => void (settle.current && clearTimeout(settle.current)), []);
	const identityNow = useRef(titleIdentity);
	identityNow.current = titleIdentity;
	const namedNow = useRef(named);
	namedNow.current = named;

	const grouping = useMemo(() => groupRows(rows, named), [rows, named]);
	const cached = useMemo(() => {
		const sets = Object.values(cachedBy);
		return sets.length ? new Set(sets.flatMap((set) => [...set!])) : null;
	}, [cachedBy]);
	const shown = useMemo(() => filterRows(rows, { ...filter, query: settled, held, cached: cachedOnly ? cached : null, fakes }, grouping), [rows, filter, settled, held, cached, cachedOnly, fakes, grouping]);
	const picked = selected.size ? rows.filter((row) => selected.has(row.hash)) : shown;

	const entry = (provider: ProviderId, row: HashlistRow, bulk: boolean): AddEntry =>
		// Debrid-Link takes a bare hash as "only if cached": a whole list as magnets would start downloads and spend its day's quota.
		provider === 'dl' && bulk ? { kind: 'hash', hash: row.hash } : { kind: 'magnet', magnet: magnetForHash(row.hash), hash: row.hash };
	const add = async (provider: ProviderId, targets: HashlistRow[], bulk: boolean) => {
		if (bulk && (stop.current || addRuns.busy(provider))) return Alert.alert('One at a time', RUN_BUSY);
		const run = bulk ? new AbortController() : null;
		if (run) stop.current = run;
		// A single add says nothing over a run's progress.
		const say = (text: string) => mounted.current && stop.current === run && setProgress(text);
		const label = PROVIDER_META[provider].label;
		const still = loginScope(provider);
		say(`Adding to ${label}…`);
		try {
			// One look per press; for a whole list it would cost a request a row (DMM web's reading too).
			if (!bulk && !(await clearedToAdd(provider, await providerToken(provider), targets[0].hash))) return;
			const work = () => addMany(
				provider,
				targets.map((row) => entry(provider, row, bulk)),
				{ cachedOnly: true, paced: bulk && (provider === 'rd' || provider === 'dl'), signal: run?.signal, still },
				(finished, total) => say(`${finished} of ${total} to ${label}`)
			);
			const result = await (run ? addRuns.only(provider, work) : work());
			const failed = result.failed.filter((failure) => failure.message !== STOPPED);
			if (!mounted.current) return;
			setSelected(NOBODY);
			if (bulk || failed.length) Alert.alert(result.done ? `Added ${plural(result.done, 'release')} to ${label}` : `Nothing added to ${label}`, failed.length ? `${plural(failed.length, 'release')} not added: ${[...new Set(failed.map((failure) => failure.message))].slice(0, 3).join(' ')}` : undefined);
		} catch (caught) {
			if (mounted.current) Alert.alert(`Could not add to ${label}`, caught instanceof Error ? caught.message : String(caught));
		} finally {
			say('');
			if (stop.current === run) stop.current = null;
		}
	};
	const missing = (provider: ProviderId, targets: HashlistRow[]) => targets.filter((row) => !library.has(`${provider}:${row.hash}`));
	const addAll = () => {
		const actions = connected.map((provider): SheetAction => {
			// Real-Debrid pauses an account that is given uncached releases in a row: only what is known to be cached, or picked by hand.
			const targets = missing(provider, picked).filter((row) => provider !== 'rd' || selected.size > 0 || cachedBy.rd?.has(row.hash));
			const label = PROVIDER_META[provider].label;
			return {
				label: `${label} · ${targets.length.toLocaleString()}`,
				onPress: () =>
					targets.length
						? confirmNativeAction(`Add ${plural(targets.length, 'release')} to ${label}?`, provider === 'rd' && targets.length > 1 ? `One a minute, so Real-Debrid does not pause your adds. Keep this list open.` : '', () => void add(provider, targets, true), `Add ${targets.length}`)
						: Alert.alert('Nothing to add', provider === 'rd' && !cachedBy.rd ? 'What Real-Debrid holds could not be checked. Pick releases by hand instead.' : 'These are already in your library.'),
			};
		});
		setSheet({ title: `Add ${plural(picked.length, 'release')} to`, actions });
	};
	const toggle = (hash: string) =>
		setSelected((current) => {
			const next = new Set(current);
			if (!next.delete(hash)) next.add(hash);
			return next;
		});
	const openRow = (row: HashlistRow) => {
		if (selected.size) return toggle(row.hash);
		const titleKey = grouping.keyOf.get(row.hash);
		const count = titleKey ? (grouping.counts.get(titleKey) ?? 1) : 1;
		setSheet({
			title: row.title,
			detail: row.filename,
			actions: [
				...missingProviders(row).map((provider) => ({ label: `Add to ${PROVIDER_META[provider].label}`, onPress: () => void add(provider, [row], false) })),
				{ label: 'Select', onPress: () => toggle(row.hash) },
				...(titleKey && count > 1 && filter.titleKey === null ? [{ label: `All ${count} of this title`, onPress: () => setFilter((current) => ({ ...current, titleKey })) }] : []),
			],
		});
	};
	const missingProviders = (row: HashlistRow) => connected.filter((provider) => !library.has(`${provider}:${row.hash}`));

	const at = page ? all.indexOf(page) : -1;
	const go = (index: number) => navigation.setParams({ page: all[index], fragment: undefined });
	const refusals = Object.entries(refused) as [ProviderId, string][];
	const checking = connected.length > Object.keys(cachedBy).length + refusals.length;
	const picker = (title: string, choices: [string, string][], current: string, set: (value: string) => void) => setSheet({ title, actions: choices.map(([value, label]) => ({ label, checked: value === current, onPress: () => set(value) })) });

	return (
		<Screen edges={edges}>
			<TvHeading title={list?.title ?? 'Hash list'} />
			{at >= 0 ? (
				<View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingTop: 6 }}>
					<IconButton icon="chevron-left" label="Previous list" color={theme.accent} disabled={at === 0} onPress={() => go(at - 1)} />
					<IconButton icon="shuffle-variant" label="Random list" color={theme.accent} onPress={() => go(other(all.length, at))} />
					<IconButton icon="chevron-right" label="Next list" color={theme.accent} disabled={at === all.length - 1} onPress={() => go(at + 1)} />
					<Text style={{ color: theme.muted, fontSize: 12.5 }}>{(at + 1).toLocaleString()} of {all.length.toLocaleString()}</Text>
				</View>
			) : null}
			{error ? <ErrorBanner message={error} actionLabel="Retry" onAction={reload} busy={loading} /> : null}
			{unread ? <ErrorBanner message={`This list could not be read. ${unread}`} /> : null}
			{refusals.length ? <Text style={{ color: theme.danger, fontSize: 12.5, paddingHorizontal: PADDING, paddingTop: 8 }}>{`Not checked on ${refusals.map(([provider]) => PROVIDER_META[provider].label).join(', ')}: ${[...new Set(refusals.map(([, message]) => message))].join(' ')}`}</Text> : null}
			{list ? (
				<>
					<View style={{ paddingHorizontal: PADDING, paddingVertical: 8 }}><SearchField accessibilityLabel="Filter this list" value={query} onChangeText={setQuery} placeholder="Filter by name" /></View>
					<View>
						<ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingHorizontal: PADDING, paddingBottom: 8 }}>
							{filter.titleKey !== null ? <FilterButton label="One title ×" active onPress={() => setFilter((current) => ({ ...current, titleKey: null }))} /> : null}
							<DropdownChip label={KINDS.find(([kind]) => kind === filter.kind)![1]} active={filter.kind !== 'all'} onPress={() => picker('Type', [KINDS[0], ['movie', `Movies (${grouping.movieCount})`], ['tv', `Shows (${grouping.tvCount})`]], filter.kind, (kind) => setFilter((current) => ({ ...current, kind: kind as HashlistFilter['kind'] })))} />
							<DropdownChip label={SORTS.find(([sort]) => sort === filter.sort)![1]} active={filter.sort !== 'title'} onPress={() => picker('Sort', SORTS, filter.sort, (sort) => setFilter((current) => ({ ...current, sort: sort as HashlistFilter['sort'] })))} />
							{connected.length ? <FilterButton label={checking ? 'Cached…' : 'Cached'} active={cachedOnly && cached !== null} onPress={() => setCachedOnly((only) => !only)} /> : null}
							<FilterButton label="One per title" active={filter.perTitle} onPress={() => setFilter((current) => ({ ...current, perTitle: !current.perTitle }))} />
							<FilterButton label="Season packs" active={filter.packsOnly} onPress={() => setFilter((current) => ({ ...current, packsOnly: !current.packsOnly }))} />
						</ScrollView>
					</View>
					<Text style={{ color: theme.muted, fontSize: 12.5, paddingHorizontal: PADDING, paddingBottom: 4 }}>
						{[shown.length === rows.length ? plural(rows.length, 'release') : `${shown.length.toLocaleString()} of ${plural(rows.length, 'release')}`, formatBytes(shown.reduce((sum, row) => sum + row.bytes, 0)), reading ? 'reading…' : ''].filter(Boolean).join(' · ')}
					</Text>
				</>
			) : null}
			{!list ? (
				error ? null : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />
			) : (
				<FillList
					data={shown}
					keyExtractor={(row) => row.hash}
					initialNumToRender={14}
					keyboardShouldPersistTaps="handled"
					onViewableItemsChanged={onViewable}
					ListEmptyComponent={reading ? undefined : <EmptyState title="No releases to show" detail={cachedOnly && cached ? 'Turn Cached off to see the rest.' : rows.length ? 'Everything here is in your library or filtered out.' : undefined} />}
					renderItem={({ item: row }) => {
						const has = connected.filter((provider) => library.has(`${provider}:${row.hash}`));
						const cachedOn = connected.filter((provider) => cachedBy[provider]?.has(row.hash));
						const isPicked = selected.has(row.hash);
						return (
							<Pressable
								accessibilityRole="button"
								accessibilityState={{ selected: isPicked }}
								accessibilityLabel={`${row.title}, ${formatBytes(row.bytes)}${programs[row.hash] ? `, contains a program: ${programs[row.hash]}` : ''}`}
								onPress={() => openRow(row)}
								onLongPress={() => toggle(row.hash)}
								style={({ pressed, focused }) => [styles.row, { minHeight: 56, gap: 10, paddingHorizontal: PADDING, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: theme.border, backgroundColor: isPicked || pressed || focused ? theme.surface : 'transparent' }]}
							>
								{selected.size ? <Icon name={isPicked ? 'checkbox-marked' : 'checkbox-blank-outline'} size={20} color={isPicked ? theme.accent : theme.muted} /> : null}
								<View style={{ flex: 1 }}>
									<Text numberOfLines={1} style={{ color: theme.text, fontSize: 14.5, fontWeight: '600' }}>{row.title}</Text>
									{row.title === row.filename ? null : <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 12 }}>{row.filename}</Text>}
									<View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginTop: 2 }}>
										<Text style={{ color: theme.muted, fontSize: 12 }}>{formatBytes(row.bytes)}</Text>
										{cachedOn.map((provider) => <Badge key={provider} provider={provider} />)}
										{programs[row.hash] ? <Text numberOfLines={1} style={{ color: theme.danger, fontSize: 12 }}>Contains a program: {programs[row.hash]}</Text> : null}
										{has.length ? <Text style={{ color: theme.accent, fontSize: 12 }}>{has.map((provider) => PROVIDER_META[provider].label).join(', ')} ✓</Text> : null}
									</View>
								</View>
								<Icon name="plus" size={20} color={theme.muted} />
							</Pressable>
						);
					}}
				/>
			)}
			{list && connected.length && (picked.length || progress) ? (
				<View style={{ flexDirection: 'row', gap: 8, padding: PADDING, borderTopWidth: 1, borderTopColor: theme.border }}>
					<Pressable accessibilityRole="button" accessibilityLabel={progress ? 'Adding' : 'Add releases'} disabled={Boolean(progress)} onPress={addAll} style={[styles.primaryButton, { flex: 1, backgroundColor: theme.accent, opacity: progress ? 0.6 : 1 }]}>
						<Text style={[styles.primaryButtonText, { color: theme.onAccent }]}>{progress || (selected.size ? `Add ${selected.size} selected` : `Add ${plural(shown.length, 'release')}`)}</Text>
					</Pressable>
					{progress || selected.size ? (
						<Pressable accessibilityRole="button" accessibilityLabel={progress ? 'Stop' : 'Clear selection'} onPress={() => (progress ? stop.current?.abort() : setSelected(NOBODY))} style={[styles.outlineButton, { borderColor: theme.border }]}>
							<Text style={[styles.outlineButtonText, { color: theme.text }]}>{progress ? 'Stop' : 'Clear'}</Text>
						</Pressable>
					) : null}
				</View>
			) : null}
			{sheet ? <ActionSheet {...sheet} onClose={() => setSheet(null)} /> : null}
		</Screen>
	);
}

function Badge({ provider }: { provider: ProviderId }) {
	return <Text accessibilityLabel={`Cached on ${PROVIDER_META[provider].label}`} style={{ backgroundColor: PROVIDER_META[provider].color, color: provider === 'tb' || provider === 'pm' ? '#fff' : '#111827', fontSize: 10.5, fontWeight: '700', borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1, overflow: 'hidden' }}>{provider.toUpperCase()}</Text>;
}
