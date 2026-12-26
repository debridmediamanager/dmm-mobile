import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Platform, RefreshControl, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { useApp } from '../AppContext';
import { editList, editSimklCustomList, holds, listChoices, simklCustomList, simklCustomLists, traktCollection, type SimklCustomList } from '../listEdits';
import type { ListEntry } from '../lists';
import type { RootStackParamList } from '../navigation';
import { useAppTheme } from '../theme';
import { ActionSheet, EmptyState, ErrorBanner, FilterButton, Screen, type SheetAction } from '../ui';
import { watched, type Tracker } from '../watched';
import { useRead } from './ExploreScreen';
import { useLibraryTitles, useTrackerLists } from './hooks';
import { FollowSimklList } from './WantedScreen';
import { count, entryCard, ListRow, PosterGrid, TvHeading } from './ListsScreen';
import { errorText } from '../offline';

const PADDING = 12;
const edges: Array<'top' | 'bottom'> = Platform.isTV ? ['top', 'bottom'] : ['bottom'];
type Navigation = NativeStackNavigationProp<RootStackParamList>;

/** Under a tracker's lists: what it keeps beyond them, read only when opened. */
export function MoreLists({ tracker }: { tracker: Tracker }) {
	const navigation = useNavigation<Navigation>();
	return tracker === 'trakt' ? (
		<ListRow name="Collection" detail="" onPress={() => navigation.navigate('OtherList', { source: 'collection' })} />
	) : (
		<ListRow name="Custom lists" detail="" onPress={() => navigation.navigate('OtherList', { source: 'custom' })} />
	);
}

/** Trakt's collection, or Simkl's custom lists and one of them. */
export function OtherListScreen({ route, navigation }: NativeStackScreenProps<RootStackParamList, 'OtherList'>) {
	const { params } = route;
	const title = params.source === 'collection' ? 'Collection' : (params.name ?? 'Custom lists');
	useEffect(() => navigation.setOptions({ title }), [navigation, title]);
	return (
		<Screen edges={edges}>
			<TvHeading title={title} />
			{params.source === 'custom' && params.id === undefined ? <CustomLists /> : <Titles id={params.source === 'custom' ? params.id : undefined} />}
		</Screen>
	);
}

function CustomLists() {
	const theme = useAppTheme();
	const navigation = useNavigation<Navigation>();
	const { simkl } = useApp();
	const { data, error, loading, reload } = useRead('simkl-custom', async () => (simkl ? simklCustomLists(simkl) : []));
	if (error) return <ErrorBanner message={error} actionLabel="Retry" onAction={reload} busy={loading} />;
	if (!data) return <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />;
	return (
		<FlatList
			data={data}
			keyExtractor={(list) => String(list.id)}
			refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} tintColor={theme.accent} />}
			contentContainerStyle={{ paddingBottom: 24, flexGrow: 1 }}
			ListEmptyComponent={<EmptyState title="No custom lists" />}
			renderItem={({ item: list }) => <ListRow name={list.name} detail={[count(list.count), list.owner ? `by ${list.owner}` : ''].filter(Boolean).join(' · ')} onPress={() => navigation.push('OtherList', { source: 'custom', id: list.id, name: list.name })} />}
		/>
	);
}

/** Trakt's collection, or with `id` one of Simkl's custom lists, as posters. */
function Titles({ id }: { id?: number }) {
	const theme = useAppTheme();
	const { trakt, simkl } = useApp();
	const library = useLibraryTitles();
	const { data, error, loading, reload } = useRead<{ items: ListEntry[]; unlinked: number; owner?: number }>(`titles:${id ?? 'collection'}`, async () => {
		if (id !== undefined) return simkl ? simklCustomList(simkl, id) : { items: [], unlinked: 0 };
		return { items: trakt ? await traktCollection(trakt) : [], unlinked: 0 };
	});
	const held = data?.items.filter((item) => library.has(item.imdbId)).length ?? 0;
	return (
		<>
			{error ? <ErrorBanner message={error} actionLabel="Retry" onAction={reload} busy={loading} /> : null}
			{data ? (
				<Text style={{ color: theme.muted, fontSize: 12.5, paddingHorizontal: PADDING, paddingTop: 8, paddingBottom: 4 }}>
					{[id === undefined ? 'Trakt' : 'Simkl', count(data.items.length), `${held.toLocaleString()} in your library`, data.unlinked ? `${data.unlinked.toLocaleString()} without an IMDb id not shown` : ''].filter(Boolean).join(' · ')}
				</Text>
			) : null}
			{id !== undefined && data?.owner ? <View style={{ flexDirection: 'row', paddingHorizontal: PADDING, paddingVertical: 4 }}><FollowSimklList owner={data.owner} id={id} /></View> : null}
			{!data ? (
				error ? null : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />
			) : data.items.length === 0 ? (
				<EmptyState title={id === undefined ? 'Your Trakt collection is empty' : 'Nothing on this list'} />
			) : (
				<PosterGrid items={data.items} card={(item) => entryCard(item, library.has(item.imdbId))} refreshing={loading} onRefresh={reload} />
			)}
		</>
	);
}

/** A title's button for the user's Trakt and Simkl lists: which it is on, and putting it on or taking it off. Nothing without a tracker. */
export function ListButton({ imdbId, kind }: { imdbId: string; kind: 'movie' | 'tv' }) {
	const { titles, simkl } = useApp();
	const connected = useTrackerLists();
	const [sheet, setSheet] = useState<{ title: string; actions: SheetAction[] } | null>(null);
	const [busy, setBusy] = useState(false);
	const choices = connected.map(({ tracker }) => ({ tracker, ...listChoices(tracker, imdbId) }));
	const on = choices.reduce((sum, { lists, status }) => sum + lists.filter((list) => holds(list, imdbId)).length + (status ? 1 : 0), 0);
	if (!choices.some(({ lists, status }) => lists.length || status)) return null;

	const run = (job: () => Promise<unknown>) => {
		if (busy) return;
		setBusy(true);
		void job()
			.catch((error) => Alert.alert('Could not change the list', errorText(error)))
			.finally(() => setBusy(false));
	};
	const entry = async (): Promise<ListEntry> => {
		const info = await titles.info(imdbId, kind).catch(() => null);
		return { imdbId, kind, title: info?.title ?? imdbId, ...(info?.year ? { year: info.year } : {}) };
	};
	const pickCustom = (list: SimklCustomList) =>
		setSheet({
			title: list.name,
			actions: [
				...(list.canAdd ? [{ label: 'Add', onPress: () => run(async () => editSimklCustomList(simkl!, list.id, await entry(), true)) }] : []),
				...(list.canRemove ? [{ label: 'Remove', destructive: true, onPress: () => run(async () => editSimklCustomList(simkl!, list.id, await entry(), false)) }] : []),
			],
		});
	const openCustom = () =>
		run(async () => {
			const lists = (await simklCustomLists(simkl!)).filter((list) => list.canAdd || list.canRemove);
			if (!lists.length) throw new Error('You have no custom lists on Simkl to change.');
			setSheet({ title: 'Simkl custom lists', actions: lists.map((list) => ({ label: list.name, onPress: () => pickCustom(list) })) });
		});
	const open = () =>
		setSheet({
			title: 'Lists',
			actions: choices.flatMap(({ tracker, lists, status }): SheetAction[] => {
				const { name } = tracker.api;
				return [
					...(status ? [{ label: `${name} · ${status}`, checked: true, onPress: () => Alert.alert(`${status} on Simkl`, 'Change its status on Simkl.') }] : []),
					...lists.map((list) => {
						const add = !holds(list, imdbId);
						return { label: `${name} · ${list.name}`, checked: !add, onPress: () => run(async () => editList(tracker, list, await entry(), add, watched.list().some((mark) => mark.imdbId === imdbId))) };
					}),
					...(tracker.api.id === 'simkl' && !tracker.account.readOnly ? [{ label: 'Simkl · Custom lists…', onPress: openCustom }] : []),
				];
			}),
		});
	return (
		<View style={{ flexDirection: 'row', paddingTop: 14 }}>
			<FilterButton icon={on ? 'bookmark-check' : 'bookmark-plus-outline'} label={busy ? 'Working…' : on ? `On ${on} ${on === 1 ? 'list' : 'lists'}` : 'Add to a list'} active={on > 0} onPress={open} />
			{sheet ? <ActionSheet {...sheet} onClose={() => setSheet(null)} /> : null}
		</View>
	);
}
