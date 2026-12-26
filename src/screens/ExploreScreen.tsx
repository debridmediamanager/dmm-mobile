import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, FlatList, Image, Linking, Platform, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { browseCard } from '../browse';
import { comingUp, fetchDetails, fetchRecentAnime, fetchShelves, GENRES, TOPICS, trailerUrl, type Shelf, type ShelfSource, type TitleDetails } from '../explore';
import type { ListEntry } from '../lists';
import type { RootStackParamList } from '../navigation';
import { animeSlug } from '../search';
import { useApp } from '../AppContext';
import { useAppTheme } from '../theme';
import { EmptyState, ErrorBanner, FilterButton, Icon, Pressable, Screen, SearchField, styles, type IconName } from '../ui';
import { webPrefs } from '../webPrefs';
import { SmallButton } from './dmmParts';
import { useLibraryTitles } from './hooks';
import { PosterGrid, TvHeading } from './ListsScreen';
import { ListButton } from './OtherListScreen';
import { QrSheet } from './QrSheet';
import { PosterCard } from './TitlesView';
import { errorText } from '../offline';

const edges: Array<'top' | 'bottom'> = Platform.isTV ? ['top', 'bottom'] : ['bottom'];
const PADDING = 12;
const GAP = 10;
const SHELF_CARD = 112;
type Navigation = NativeStackNavigationProp<RootStackParamList>;

/** Reads once per `key`, again on `reload`; an answer for an earlier key is dropped. */
export function useRead<T>(key: string, read: () => Promise<T>): { data: T | null; error: string; loading: boolean; reload: () => void } {
	const [state, setState] = useState<{ key: string; data: T | null; error: string; loading: boolean }>({ key, data: null, error: '', loading: true });
	const run = useRef(0);
	const latest = useRef(read);
	latest.current = read;
	const reload = useCallback(() => {
		const mine = ++run.current;
		setState((current) => ({ key, data: current.key === key ? current.data : null, error: '', loading: true }));
		latest.current().then(
			(data) => mine === run.current && setState({ key, data, error: '', loading: false }),
			(error: unknown) => mine === run.current && setState((current) => ({ ...current, error: errorText(error), loading: false }))
		);
	}, [key]);
	useEffect(() => {
		reload();
		return () => void run.current++;
	}, [reload]);
	return { data: state.key === key ? state.data : null, error: state.error, loading: state.loading, reload };
}

export function HubRow({ icon, title, detail, onPress, preferred }: { icon: IconName; title: string; detail: string; onPress: () => void; preferred?: boolean }) {
	const theme = useAppTheme();
	return (
		<Pressable hasTVPreferredFocus={Platform.isTV && preferred} accessibilityRole="button" accessibilityLabel={`${title}, ${detail}`} onPress={onPress} style={({ pressed, focused }) => [styles.row, { minHeight: 54, gap: 12, paddingHorizontal: PADDING, borderBottomWidth: 1, borderBottomColor: theme.border, backgroundColor: pressed || focused ? theme.surface : 'transparent' }]}>
			<Icon name={icon} size={22} color={theme.accent} />
			<View style={{ flex: 1 }}>
				<Text style={{ color: theme.text, fontSize: 15, fontWeight: '600' }}>{title}</Text>
				<Text style={{ color: theme.muted, fontSize: 12.5 }}>{detail}</Text>
			</View>
			<Icon name="chevron-right" size={22} color={theme.muted} />
		</Pressable>
	);
}

/** DMM web's Browse page and its dashboard's shortcuts: a genre, a topic, or whatever word is typed. */
export function ExploreScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Explore'>) {
	const theme = useAppTheme();
	const [typed, setTyped] = useState('');
	const word = typed.trim().toLowerCase();
	useSyncExternalStore(webPrefs.subscribe, webPrefs.getVersion);
	const topics = word ? TOPICS.filter((topic) => topic.includes(word)) : TOPICS;
	const open = (source: ShelfSource, title: string) => navigation.navigate('Shelves', { source, title });
	const heading = (text: string) => <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: '700', paddingHorizontal: PADDING, paddingTop: 16, paddingBottom: 8 }}>{text}</Text>;
	const chips = { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: PADDING } as const;
	return (
		<Screen edges={edges}>
			<TvHeading title="Browse" />
			<ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 24 }}>
				<HubRow preferred icon="update" title="Recently updated" detail="Titles with new releases" onPress={() => open({ type: 'recent' }, 'Recently updated')} />
				<HubRow icon="movie-open-outline" title="Movies" detail="Trakt's popular, trending and coming soon" onPress={() => navigation.navigate('Browse', { kind: 'movies' })} />
				<HubRow icon="television-classic" title="Shows" detail="Trakt's popular, trending and coming soon" onPress={() => navigation.navigate('Browse', { kind: 'shows' })} />
				{webPrefs.on('hideAnime') ? null : <HubRow icon="star-four-points-outline" title="Anime" detail="Recently updated seasons, films and OVAs" onPress={() => navigation.navigate('Anime')} />}
				<HubRow icon="send-outline" title="Transfers" detail="What is on its way to Real-Debrid" onPress={() => navigation.navigate('Transfers')} />
				<HubRow icon="hand-heart-outline" title="Requests" detail="Ask for a release, or send one" onPress={() => navigation.navigate('Requests')} />
				<HubRow icon="bookmark-check-outline" title="Wanted" detail="Titles your zurg fetches" onPress={() => navigation.navigate('Wanted')} />
				<HubRow icon="format-list-bulleted" title="Hash lists" detail="Shared libraries to add from" onPress={() => navigation.navigate('Hashlists')} />
				<HubRow icon="book-open-variant" title="Books" detail="Ebooks, audiobooks and papers" onPress={() => navigation.navigate('Books')} />
				<HubRow icon="music" title="Music" detail="Albums to play from Real-Debrid" onPress={() => navigation.navigate('Music')} />
				{heading('Genres')}
				<View style={chips}>{GENRES.map(([slug, name]) => <FilterButton key={slug} label={name} active={false} onPress={() => open({ type: 'genre', genre: slug }, name)} />)}</View>
				{heading('Lists about')}
				<View style={{ paddingHorizontal: PADDING, paddingBottom: 10 }}><SearchField accessibilityLabel="Find lists about" value={typed} onChangeText={setTyped} placeholder="Any word, such as heist" /></View>
				<View style={chips}>
					{word && !TOPICS.includes(word) ? <FilterButton label={`Lists about “${word}”`} active onPress={() => open({ type: 'topic', topic: word }, word)} /> : null}
					{topics.map((topic) => <FilterButton key={topic} label={topic} active={false} onPress={() => open({ type: 'topic', topic }, topic)} />)}
				</View>
			</ScrollView>
		</Screen>
	);
}

/** A row of posters that scrolls sideways, under its name. */
function ShelfRow({ shelf, held }: { shelf: Shelf; held: (item: ListEntry) => boolean }) {
	const theme = useAppTheme();
	const navigation = useNavigation<Navigation>();
	return (
		<View style={{ paddingTop: 12 }}>
			<Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: '700', paddingHorizontal: PADDING, paddingBottom: 8 }}>{shelf.title}</Text>
			<FlatList
				horizontal
				data={shelf.entries}
				keyExtractor={(item) => item.imdbId}
				showsHorizontalScrollIndicator={false}
				initialNumToRender={5}
				windowSize={5}
				contentContainerStyle={{ gap: GAP, paddingHorizontal: PADDING }}
				renderItem={({ item }) => <PosterCard imdbId={item.imdbId} width={SHELF_CARD} {...shelfCard(item, held(item))} onPress={() => navigation.push('Title', { imdbId: item.imdbId, kind: item.kind, title: item.title || undefined, year: item.year })} />}
			/>
		</View>
	);
}

/** DMM's recently updated list names no titles: the poster does, and screen readers get the id. */
const shelfCard = (item: ListEntry, held: boolean) => browseCard(item.title ? item : { ...item, title: item.imdbId }, held);

const EMPTY: Record<ShelfSource['type'], string> = {
	topic: 'No lists about this',
	genre: 'Nothing in this genre right now',
	recent: 'Nothing updated lately',
	search: 'Nothing found',
	related: 'No related titles',
	person: 'No credits',
};

export function ShelvesScreen({ route }: NativeStackScreenProps<RootStackParamList, 'Shelves'>) {
	const theme = useAppTheme();
	const { source, title } = route.params;
	const library = useLibraryTitles();
	const { data, error, loading, reload } = useRead(JSON.stringify(source), () => fetchShelves(source));
	return (
		<Screen edges={edges}>
			<TvHeading title={title} />
			{error ? <ErrorBanner message={error} actionLabel="Retry" onAction={reload} busy={loading} /> : null}
			{!data ? (
				error ? null : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />
			) : data.length === 0 ? (
				<EmptyState title={EMPTY[source.type]} />
			) : data.length === 1 ? (
				<PosterGrid items={data[0].entries} card={(item) => shelfCard(item, library.has(item.imdbId))} refreshing={loading} onRefresh={reload} />
			) : (
				<FlatList data={data} keyExtractor={(shelf) => shelf.title} refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} tintColor={theme.accent} />} contentContainerStyle={{ paddingBottom: 24 }} renderItem={({ item }) => <ShelfRow shelf={item} held={(entry) => library.has(entry.imdbId)} />} />
			)}
		</Screen>
	);
}

/** DMM web's /anime page. An entry is an AniDB season, film or OVA, with releases of its own. */
export function AnimeScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Anime'>) {
	const theme = useAppTheme();
	const { data, error, loading, reload } = useRead('anime', () => fetchRecentAnime());
	return (
		<Screen edges={edges}>
			<TvHeading title="Anime" />
			<View style={{ flexDirection: 'row', gap: 8, padding: PADDING }}>
				<FilterButton label="Popular anime" active={false} onPress={() => navigation.navigate('Shelves', { source: { type: 'genre', genre: 'anime' }, title: 'Anime' })} />
				<FilterButton label="Donghua" active={false} onPress={() => navigation.navigate('Shelves', { source: { type: 'genre', genre: 'donghua' }, title: 'Donghua' })} />
			</View>
			{error ? <ErrorBanner message={error} actionLabel="Retry" onAction={reload} busy={loading} /> : null}
			{!data ? (error ? null : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />) : (
				<FlatList
					data={data}
					keyExtractor={(entry) => entry.id}
					refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} tintColor={theme.accent} />}
					contentContainerStyle={{ paddingBottom: 24 }}
					renderItem={({ item }) => (
						<Pressable accessibilityRole="button" accessibilityLabel={`${item.title}, ${item.type || 'anime'}`} onPress={() => navigation.navigate('Releases', { kind: 'anime', slug: animeSlug(item.id), title: item.title })} style={({ pressed, focused }) => [styles.row, { gap: 12, minHeight: 76, paddingHorizontal: PADDING, borderBottomWidth: 1, borderBottomColor: theme.border, backgroundColor: pressed || focused ? theme.surface : 'transparent' }]}>
							{item.poster ? <Image source={{ uri: item.poster }} style={{ width: 44, height: 66, borderRadius: 4 }} accessibilityIgnoresInvertColors /> : <View style={{ width: 44 }} />}
							<View style={{ flex: 1 }}>
								<Text numberOfLines={2} style={{ color: theme.text, fontSize: 15, fontWeight: '600' }}>{item.title}</Text>
								<Text style={{ color: theme.muted, fontSize: 12.5 }}>{item.type}</Text>
							</View>
						</Pressable>
					)}
				/>
			)}
		</Screen>
	);
}

/** What airs or is released next is asked again after this long. */
const NEWS_MS = 6 * 3600 * 1000;

/** Under a title's buttons: its trailer, on YouTube (a QR code on a TV), and what is still to come. */
export function TitleNews({ imdbId, kind }: { imdbId: string; kind: 'movie' | 'tv' }) {
	const theme = useAppTheme();
	const { titles } = useApp();
	const [qr, setQr] = useState(false);
	const { data } = useRead(`news:${imdbId}`, () => titles.info(imdbId, kind, NEWS_MS));
	const trailer = data ? trailerUrl(data) : null;
	const coming = data ? comingUp(data, kind) : null;
	if (!trailer && !coming) return null;
	return (
		<View style={[styles.row, { flexWrap: 'wrap', marginTop: 10 }]}>
			{trailer ? <SmallButton icon="play" label="Watch trailer" onPress={() => (Platform.isTV ? setQr(true) : void Linking.openURL(trailer).catch(() => Alert.alert('Could not open the trailer', trailer)))} /> : null}
			{coming ? <Text accessibilityLabel={coming.detail} style={{ color: theme.muted, fontSize: 13, flexShrink: 1 }}>{coming.label}</Text> : null}
			{qr && trailer ? <QrSheet title={`${data?.title ?? ''} trailer`.trim()} url={trailer} detail="Scan to watch it on YouTube with your phone." onClose={() => setQr(false)} /> : null}
		</View>
	);
}

/** What DMM web's info and related pages add to a title: its facts, cast (each opens their credits) and similar titles. */
export function TitleExtras({ imdbId, kind }: { imdbId: string; kind: 'movie' | 'tv' }) {
	const theme = useAppTheme();
	const navigation = useNavigation<Navigation>();
	const library = useLibraryTitles();
	const details = useRead<TitleDetails>(`details:${imdbId}`, () => fetchDetails(imdbId, kind));
	const related = useRead<Shelf[]>(`related:${imdbId}`, () => fetchShelves({ type: 'related', imdbId, kind }));
	const people = details.data?.people ?? [];
	return (
		<View style={{ marginHorizontal: -16, paddingBottom: 12 }}>
			<View style={{ paddingHorizontal: 16 }}><ListButton imdbId={imdbId} kind={kind} /></View>
			{details.data && (details.data.facts.length || details.data.genres.length) ? <Text style={{ color: theme.muted, fontSize: 13, paddingHorizontal: 16, paddingTop: 14 }}>{[...details.data.facts, ...details.data.genres].join(' · ')}</Text> : null}
			{details.data?.aired ? <Text style={{ color: theme.muted, fontSize: 13, paddingHorizontal: 16, paddingTop: 4 }}>{details.data.aired}</Text> : null}
			{people.length ? (
				<View style={{ paddingTop: 16 }}>
					<Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: '700', paddingHorizontal: PADDING, paddingBottom: 8 }}>Cast and makers</Text>
					<FlatList
						horizontal
						data={people}
						keyExtractor={(person) => person.name}
						showsHorizontalScrollIndicator={false}
						contentContainerStyle={{ gap: GAP, paddingHorizontal: PADDING }}
						renderItem={({ item: person }) => (
							<Pressable disabled={!person.slug} accessibilityRole="button" accessibilityLabel={`${person.name}${person.role ? `, ${person.role}` : ''}`} onPress={() => navigation.push('Shelves', { source: { type: 'person', slug: person.slug! }, title: person.name })} style={({ pressed }) => ({ width: 88, borderRadius: 8, opacity: pressed ? 0.6 : 1 })}>
								<View style={{ width: 88, height: 88, borderRadius: 44, overflow: 'hidden', backgroundColor: theme.surface, alignItems: 'center', justifyContent: person.photo ? 'flex-start' : 'center' }}>
									{person.photo ? <Image source={{ uri: person.photo }} style={{ width: 88, height: 132 }} accessibilityIgnoresInvertColors /> : <Icon name="account" size={36} color={theme.muted} />}
								</View>
								<Text numberOfLines={2} style={{ color: theme.text, fontSize: 12.5, fontWeight: '600', textAlign: 'center', marginTop: 4 }}>{person.name}</Text>
								<Text numberOfLines={2} style={{ color: theme.muted, fontSize: 11.5, textAlign: 'center' }}>{person.role}</Text>
							</Pressable>
						)}
					/>
				</View>
			) : null}
			{related.data?.map((shelf) => <ShelfRow key={shelf.title} shelf={shelf} held={(entry) => library.has(entry.imdbId)} />)}
		</View>
	);
}
