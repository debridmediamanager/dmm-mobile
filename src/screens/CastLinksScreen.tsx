import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Platform, RefreshControl, Text, View } from 'react-native';
import { useApp } from '../AppContext';
import { castKey, castName, deleteCastLink, fetchCastLinks, filterCastLinks, openInStremio, type CastLink, type CastTitle } from '../cast';
import { castLogin } from '../castStore';
import { confirmNativeAction } from '../confirmAction';
import { formatBytes } from '../core';
import type { RootStackParamList } from '../navigation';
import { useAppTheme } from '../theme';
import { fetchTitleInfo } from '../titles';
import { EmptyState, ErrorBanner, FilterButton, Icon, Pressable, Screen, SearchField, styles, useLayout } from '../ui';
import { openStremio } from './castParts';
import { useRead } from './ExploreScreen';
import { useLibraryTitles } from './hooks';
import { TvHeading } from './ListsScreen';
import { reasonOf, toolEdges, ToolButton, Wrap } from './toolParts';

type Row = { title: CastTitle } | { link: CastLink };

/** DMM web's /stremio/manage pages: what was cast to one addon, to open or delete. */
export function CastLinksScreen({ route }: NativeStackScreenProps<RootStackParamList, 'CastLinks'>) {
	const { service } = route.params;
	const theme = useAppTheme();
	const { wide } = useLayout();
	const app = useApp();
	const { data, error, loading, reload } = useRead(service, async () => {
		const login = await castLogin(service, app);
		if (!login) throw new Error(`Sign in to ${castName(service)} first.`);
		return fetchCastLinks(service, login);
	});
	const names = useNames(data ?? []);
	const [typed, setTyped] = useState('');
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
	const [progress, setProgress] = useState('');
	const [failed, setFailed] = useState('');

	const titles = useMemo(() => (data ?? []).map((title) => ({ ...title, links: title.links.filter((link) => !gone.has(castKey(link))) })).filter(({ links }) => links.length), [data, gone]);
	const shown = useMemo(() => filterCastLinks(titles, names, typed), [titles, names, typed]);
	const rows = useMemo(() => shown.flatMap((title): Row[] => [{ title }, ...title.links.map((link) => ({ link }))]), [shown]);
	const links = shown.flatMap((title) => title.links);
	// Only what the filter shows is ever deleted.
	const chosen = links.filter((link) => selected.has(castKey(link)));
	const toggle = (group: readonly CastLink[]) => {
		const next = new Set(selected);
		const all = group.every((link) => next.has(castKey(link)));
		for (const link of group) next[all ? 'delete' : 'add'](castKey(link));
		setSelected(next);
	};

	const remove = async (targets: readonly CastLink[]) => {
		setFailed('');
		const missed: string[] = [];
		try {
			const login = await castLogin(service, app);
			if (!login) throw new Error(`Sign in to ${castName(service)} first.`);
			for (const [index, link] of targets.entries()) {
				setProgress(`Deleting ${index + 1} of ${targets.length}…`);
				try {
					await deleteCastLink(service, login, link);
					setGone((current) => new Set(current).add(castKey(link)));
				} catch (caught) {
					missed.push(reasonOf(caught));
				}
			}
			if (missed.length) setFailed(`${missed.length} of ${targets.length} not deleted. ${missed[0]}`);
		} catch (caught) {
			setFailed(reasonOf(caught));
		} finally {
			setProgress('');
			setSelected(new Set());
		}
	};
	const refresh = () => { setGone(new Set()); setSelected(new Set()); reload(); };
	const box = (on: boolean) => <Icon name={on ? 'checkbox-marked' : 'checkbox-blank-outline'} size={22} color={on ? theme.accent : theme.muted} />;
	const nameOf = (title: CastTitle) => names[title.imdbId] ?? title.imdbId;

	return (
		<Screen edges={[...toolEdges]}>
			<TvHeading title={`${castName(service)} cast links`} />
			{error || failed ? <ErrorBanner message={error || failed} actionLabel={error ? 'Retry' : undefined} onAction={error ? refresh : undefined} busy={loading} /> : null}
			{!data ? (error ? null : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />) : (
				<>
					<View style={[{ paddingHorizontal: 12, paddingVertical: 8, gap: 8 }, wide && styles.contentWide]}>
						<SearchField value={typed} onChangeText={setTyped} placeholder="Filter by title or file" accessibilityLabel="Filter cast links" />
						<Wrap>
							<FilterButton label={chosen.length && chosen.length === links.length ? 'Select none' : 'Select all'} active={false} onPress={() => toggle(links)} />
							{chosen.length ? <ToolButton kind="danger" icon="delete-outline" label={progress || `Delete ${chosen.length}`} accessibilityLabel={`Delete ${chosen.length} selected cast links`} disabled={Boolean(progress)} onPress={() => confirmNativeAction('Delete?', `Remove ${chosen.length} ${chosen.length === 1 ? 'link' : 'links'} from Stremio. Your ${castName(service)} library keeps its files.`, () => void remove(chosen), 'Delete')} /> : <Text style={{ color: theme.muted, fontSize: 13 }}>{progress || `${links.length} ${links.length === 1 ? 'link' : 'links'}`}</Text>}
						</Wrap>
					</View>
					<FlatList
						data={rows}
						keyExtractor={(row) => ('title' in row ? row.title.imdbId : castKey(row.link))}
						refreshControl={Platform.isTV ? undefined : <RefreshControl refreshing={loading} onRefresh={refresh} tintColor={theme.accent} />}
						contentContainerStyle={[{ paddingBottom: 24 }, wide && styles.contentWide]}
						ListEmptyComponent={<EmptyState title={titles.length ? 'Nothing matches' : 'Nothing cast yet'} />}
						renderItem={({ item: row }) => {
							const group = 'title' in row ? row.title.links : [row.link];
							const first = group[0];
							const on = group.every((link) => selected.has(castKey(link)));
							const name = 'title' in row ? nameOf(row.title) : row.link.name;
							return (
								<View style={[styles.row, { gap: 0, borderBottomWidth: 1, borderBottomColor: theme.border, paddingLeft: 'title' in row ? 4 : 20 }]}>
									<Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={`Select ${name}`} onPress={() => toggle(group)} style={[styles.row, { flex: 1, minHeight: 46, paddingHorizontal: 8 }]}>
										{box(on)}
										<View style={{ flex: 1, paddingVertical: 6 }}>
											<Text numberOfLines={2} style={{ color: theme.text, fontSize: 'title' in row ? 15 : 13.5, fontWeight: 'title' in row ? '700' : '400' }}>{name}</Text>
											{'link' in row ? <Text style={{ color: theme.muted, fontSize: 12 }}>{[row.link.season === undefined ? '' : `S${row.link.season} E${row.link.episode}`, row.link.size ? formatBytes(row.link.size * 1024 * 1024) : ''].filter(Boolean).join(' · ')}</Text> : null}
										</View>
									</Pressable>
									{'title' in row ? <Pressable accessibilityRole="button" accessibilityLabel={`Open ${name} in Stremio`} onPress={() => openStremio(openInStremio(first))} style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' }}><Icon name="open-in-new" size={20} color={theme.accent} /></Pressable> : null}
								</View>
							);
						}}
					/>
				</>
			)}
		</Screen>
	);
}

const cached: Record<string, string> = {};
/** Title names: the library's own first, the rest from DMM, four at a time. */
function useNames(titles: readonly CastTitle[]): Record<string, string> {
	const library = useLibraryTitles();
	const [names, setNames] = useState<Record<string, string>>({ ...cached });
	const wanted = titles.map(({ imdbId }) => imdbId).join();
	useEffect(() => {
		let active = true;
		const queue = titles.filter(({ imdbId }) => {
			const held = library.get(imdbId)?.title;
			if (held) cached[imdbId] ??= held;
			return !cached[imdbId];
		});
		setNames({ ...cached });
		const work = async () => {
			for (let next = queue.shift(); next && active; next = queue.shift()) {
				const { title, year } = await fetchTitleInfo(next.imdbId, next.kind).catch(() => ({ title: undefined, year: undefined }));
				if (title) {
					cached[next.imdbId] = year ? `${title} (${year})` : title;
					if (active) setNames({ ...cached });
				}
			}
		};
		void Promise.all([work(), work(), work(), work()]);
		return () => { active = false; };
		// Names are read once per list; a library that loads later changes none of them.
	}, [wanted]);
	return names;
}
