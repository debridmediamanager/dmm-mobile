import { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, Image, Linking, Platform, SectionList, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useApp } from '../AppContext';
import { dmmPageUrl, imdbIdIn, kindOfImdbId, searchAnime, searchTarget, searchTitles, type SearchRow } from '../search';
import type { RootStackParamList } from '../navigation';
import { useAppTheme } from '../theme';
import { DMM_ORIGIN } from '../tvLink';
import { QrSheet } from './QrSheet';
import { EmptyState, ErrorBanner, Pressable, Screen, SearchField, styles } from '../ui';
import { webPrefs } from '../webPrefs';
import { errorText } from '../offline';

const ROW = 64;
const DEBOUNCE_MS = 300;

interface Results {
	query: string;
	titles: SearchRow[];
	anime: SearchRow[];
	error?: string;
}

/** DMM's quick search; a film or show opens its page here, an anime entry its releases. */
export function SearchScreen() {
	const theme = useAppTheme();
	const { browserState } = useApp();
	const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
	const [qr, setQr] = useState<{ title: string; url: string } | null>(null);
	const [query, setQuery] = useState('');
	const [results, setResults] = useState<Results>({ query: '', titles: [], anime: [] });
	const [opening, setOpening] = useState<string | null>(null);
	const typed = query.trim();
	useSyncExternalStore(webPrefs.subscribe, webPrefs.getVersion);
	const hideAnime = webPrefs.on('hideAnime');

	useEffect(() => {
		if (!typed || imdbIdIn(typed)) return;
		let current = true;
		const timer = setTimeout(() => {
			// Anime is extra: its failure (the endpoint's 30 a minute) leaves the titles.
			void Promise.all([searchTitles(typed).catch((error: unknown) => error as Error), hideAnime ? [] : searchAnime(typed).catch(() => [])]).then(([titles, anime]) => {
				if (!current) return;
				setResults(titles instanceof Error ? { query: typed, titles: [], anime, error: titles.message } : { query: typed, titles, anime });
			});
		}, DEBOUNCE_MS);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [hideAnime, typed]);

	const open = async (row: SearchRow) => {
		const target = searchTarget(row);
		if (target.screen === 'title') {
			if (row.badge !== 'IMDb') return navigation.navigate('Title', { imdbId: target.imdbId, kind: row.badge === 'Show' ? 'tv' : 'movie', title: row.title, year: row.year });
			setOpening(row.key);
			const kind = await kindOfImdbId(target.imdbId).catch(() => 'movie' as const);
			setOpening(null);
			return navigation.navigate('Title', { imdbId: target.imdbId, kind });
		}
		if (target.screen === 'anime') return navigation.navigate('Releases', { kind: 'anime', slug: target.slug, title: row.title });
		// A TV has no browser: the plain page as a QR code, never with a sign-in code.
		if (Platform.isTV) return setQr({ title: row.title, url: `${DMM_ORIGIN}${row.path}` });
		setOpening(row.key);
		try {
			await Linking.openURL(await dmmPageUrl(row.path, await browserState()));
		} catch (error) {
			Alert.alert('Could not open DMM', errorText(error));
		} finally {
			setOpening(null);
		}
	};

	const imdb = imdbIdIn(typed);
	const sections = imdb
		? [{ title: '', data: [{ key: imdb, title: `Open ${imdb}`, badge: 'IMDb', anime: false, path: `/x/${imdb}/`, imdbId: imdb }] }]
		: results.query === typed
			? [{ title: '', data: results.titles }, ...(results.anime.length ? [{ title: 'Anime', data: results.anime }] : [])]
			: [];
	const loading = Boolean(typed) && !imdb && results.query !== typed;

	return (
		<Screen>
			<View style={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: 6, gap: 6 }}>
				<Text style={{ color: theme.text, fontSize: 20, fontWeight: '700' }}>Search</Text>
				<SearchField accessibilityLabel="Search DMM" value={query} onChangeText={setQuery} placeholder={hideAnime ? 'Movie, show or IMDb id' : 'Movie, show, anime or IMDb id'} />
			</View>
			{results.error && results.query === typed ? <ErrorBanner message={results.error} /> : null}
			{!typed ? (
				<EmptyState title="Search DMM" detail="Find a film or show by name, or paste an IMDb id." />
			) : loading ? (
				<ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />
			) : sections.every((section) => !section.data.length) ? (
				<EmptyState title="Nothing found" />
			) : (
				<SectionList
					sections={sections}
					keyExtractor={(row) => row.key}
					keyboardDismissMode="on-drag"
					keyboardShouldPersistTaps="handled"
					stickySectionHeadersEnabled={false}
					renderSectionHeader={({ section }) =>
						section.title ? <Text style={{ color: '#e879f9', fontSize: 12, fontWeight: '700', letterSpacing: 0.8, paddingHorizontal: 12, paddingVertical: 6 }}>{section.title.toUpperCase()}</Text> : null
					}
					ListFooterComponent={imdb ? undefined : (
						<Pressable accessibilityRole="button" onPress={() => navigation.navigate('Shelves', { source: { type: 'search', query: typed }, title: typed })} style={({ pressed, focused }) => ({ minHeight: 48, justifyContent: 'center', paddingHorizontal: 12, backgroundColor: pressed || focused ? theme.surface : 'transparent' })}>
							<Text style={{ color: theme.accent, fontSize: 14.5, fontWeight: '700' }}>All results</Text>
						</Pressable>
					)}
					renderItem={({ item: row }) => (
						<Pressable
							accessibilityRole="button"
							accessibilityLabel={`${row.title}${row.year ? ` (${row.year})` : ''}, ${row.badge}`}
							onPress={() => void open(row)}
							disabled={opening !== null}
							style={({ pressed, focused }) => [styles.row, { height: ROW, paddingLeft: 12, borderBottomWidth: 1, borderBottomColor: theme.border, backgroundColor: pressed || focused ? theme.surface : 'transparent' }]}
						>
							<Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontSize: 15, fontWeight: '600' }}>
								{row.title}
								{row.year ? <Text style={{ color: theme.muted, fontWeight: '400' }}>{`  (${row.year})`}</Text> : null}
							</Text>
							{opening === row.key ? <ActivityIndicator color={theme.accent} /> : (
								<View style={{ backgroundColor: theme.input, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 }}>
									<Text style={{ color: row.anime ? '#e879f9' : theme.muted, fontSize: 12 }}>{row.badge}</Text>
								</View>
							)}
							{row.poster ? <Image source={{ uri: row.poster }} style={{ width: ROW * (2 / 3), height: ROW }} resizeMode="cover" accessibilityIgnoresInvertColors /> : <View style={{ width: ROW * (2 / 3) }} />}
						</Pressable>
					)}
				/>
			)}
			{qr ? <QrSheet {...qr} onClose={() => setQr(null)} /> : null}
		</Screen>
	);
}
