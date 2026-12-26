import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { ActivityIndicator, Alert, FlatList, Image, Platform, ScrollView, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { useApp } from '../AppContext';
import { formatBytes } from '../core';
import { coverUri, fetchAlbum, fetchAlbums, fetchArtist, fetchPopular, searchMusic, trackUrl, type AlbumPage, type AlbumSort, type AlbumType, type PlaylistDetail } from '../music';
import { saveTracks } from '../musicFiles';
import { musicAccount, musicLogin, musicPlayer, openMusic } from '../musicStore';
import type { MusicPage, RootStackParamList } from '../navigation';
import { confirmNativeAction } from '../confirmAction';
import { canSaveFiles, pickFolder } from '../saveFiles';
import { useAppTheme } from '../theme';
import { ActionSheet, DropdownChip, EmptyState, ErrorBanner, FilterButton, Icon, IconButton, Pressable, Screen, SearchField, styles, TextField, type IconName, type SheetAction } from '../ui';
import type { MusicAlbum, MusicTrack } from '../webStubs/pages/api/music/library';
import { artistRoute, contextRoute } from '../web/components/music/routes';
import type { QueuedTrack } from '../web/components/music/types';
import { albumItems, catalogAlbum, formatDuration, rowItem, trackRef, trackTitle } from '../web/components/music/utils';
import { HubRow, useRead } from './ExploreScreen';
import { TvHeading } from './ListsScreen';

const edges: Array<'top' | 'bottom'> = Platform.isTV ? ['top', 'bottom'] : ['bottom'];
const PADDING = 12;
const GAP = 10;
const SHELF_CARD = 124;
const TYPES: [AlbumType, string][] = [['all', 'All'], ['album', 'Albums'], ['ep', 'EPs'], ['single', 'Singles'], ['compilation', 'Compilations']];
const SORTS: [AlbumSort, string][] = [['name', 'Name'], ['artist', 'Artist'], ['year', 'Year'], ['recent', 'Newest here']];
const count = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const orAlert = (title: string) => (error: unknown) => Alert.alert(title, messageOf(error));

type Open = (page: MusicPage) => void;
const usePlayer = () => {
	useSyncExternalStore(musicPlayer.subscribe, musicPlayer.getVersion);
	return musicPlayer;
};
const useAccount = () => {
	useSyncExternalStore(musicAccount.subscribe, musicAccount.getVersion);
	return musicAccount;
};

// ---- One download at a time, shown on every music page ----

const saving = { status: '', stop: null as AbortController | null, listeners: new Set<() => void>() };
const setSaving = (status: string) => {
	saving.status = status;
	saving.listeners.forEach((listener) => listener());
};
const watchSaving = (listener: () => void) => {
	saving.listeners.add(listener);
	return () => void saving.listeners.delete(listener);
};
async function download(album: MusicAlbum, tracks: MusicTrack[]) {
	if (saving.stop) return Alert.alert('A download is running');
	const stop = (saving.stop = new AbortController());
	try {
		const folder = await pickFolder();
		if (!folder) return;
		const { saved, failed } = await saveTracks(album, tracks, folder, async (track) => trackUrl(track, (await musicLogin.current()).token), (index) => setSaving(`Saving ${index + 1} of ${tracks.length} · ${trackTitle(tracks[index])}`), stop.signal);
		if (failed.length) Alert.alert(`${count(saved, 'track')} saved, ${failed.length} not`, failed.slice(0, 5).map(({ track, message }) => `${trackTitle(track)}: ${message}`).join('\n'));
		else if (!stop.signal.aborted) Alert.alert('Saved', `${count(saved, 'track')} of ${album.album}`);
	} catch (error) {
		Alert.alert('Not saved', messageOf(error));
	} finally {
		saving.stop = null;
		setSaving('');
	}
}
async function downloadAlbum(summary: MusicAlbum) {
	const album = summary.tracks.length ? summary : await fetchAlbum(summary.hash);
	confirmNativeAction('Download this album?', `${album.album} · ${count(album.tracks.length, 'file')} · ${formatBytes(album.totalBytes)}`, () => void download(album, album.tracks), 'Download');
}

// ---- Menus ----

type Menu = { title: string; detail?: string; actions: SheetAction[] };
function playlistMenu(items: QueuedTrack[], show: (menu: Menu) => void): SheetAction {
	const refs = items.map(({ track, album }) => trackRef(track, album));
	const add = (id: string, name: string) => musicAccount.addToPlaylist(id, refs).then(() => Alert.alert(`Added to ${name}`), orAlert('Not added'));
	return {
		label: 'Add to playlist',
		onPress: () => show({
			title: 'Add to playlist',
			actions: [
				{ label: 'New playlist', onPress: () => void musicAccount.createPlaylist().then(({ id, name }) => add(id, name), orAlert('Could not create the playlist')) },
				...musicAccount.shelf.playlists.map(({ id, name }) => ({ label: name, onPress: () => void add(id, name) })),
			],
		}),
	};
}
function trackMenu(item: QueuedTrack, open: Open, show: (menu: Menu) => void, extra: SheetAction[] = []): Menu {
	const { track, album } = item;
	const liked = musicAccount.liked.has(track.id);
	return {
		title: trackTitle(track),
		detail: `${album.artist} · ${album.album}`,
		actions: [
			{ label: 'Play next', onPress: () => musicPlayer.playNext([item]) },
			{ label: 'Add to queue', onPress: () => musicPlayer.addToQueue([item]) },
			...(musicAccount.ready ? [playlistMenu([item], show), { label: liked ? 'Remove from Liked Songs' : 'Save to Liked Songs', onPress: () => like(item) }] : []),
			{ label: 'Go to album', onPress: () => open({ name: 'album', hash: track.hash }) },
			{ label: 'Go to artist', onPress: () => open(artistRoute(album)) },
			...(canSaveFiles ? [{ label: 'Download', onPress: () => void download(album.tracks.length ? album : { ...album, tracks: [track] }, [track]) }] : []),
			...extra,
		],
	};
}
const like = ({ track, album }: QueuedTrack) => void musicAccount.like(trackRef(track, album), !musicAccount.liked.has(track.id)).catch(orAlert('Liked Songs not changed'));
const saveAlbum = (album: MusicAlbum) => void musicAccount.save(album, !musicAccount.isSaved(album.mbid)).catch(orAlert('Your Library not changed'));

/** Plays an album that may be a summary, reading its tracks first. */
const withTracks = (album: MusicAlbum, use: (items: QueuedTrack[], full: MusicAlbum) => void) =>
	void (album.tracks.length ? Promise.resolve(album) : fetchAlbum(album.hash)).then((full) => use(albumItems(full), full), orAlert(album.album));
const playAlbum = (album: MusicAlbum) => withTracks(album, (items) => musicPlayer.playContext(items, 0, `album:${album.hash}`));
function albumMenu(album: MusicAlbum, open: Open, show: (menu: Menu) => void): Menu {
	return {
		title: album.album,
		detail: album.artist,
		actions: [
			{ label: 'Play', onPress: () => playAlbum(album) },
			{ label: 'Play next', onPress: () => withTracks(album, musicPlayer.playNext) },
			{ label: 'Add to queue', onPress: () => withTracks(album, musicPlayer.addToQueue) },
			...(musicAccount.ready
				? [
						{ label: musicAccount.isSaved(album.mbid) ? 'Remove from Your Library' : 'Save to Your Library', onPress: () => saveAlbum(album) },
						{ label: 'Add to playlist', onPress: () => withTracks(album, (items) => playlistMenu(items, show).onPress()) },
					]
				: []),
			{ label: 'Go to artist', onPress: () => open(artistRoute(album)) },
			...(canSaveFiles ? [{ label: 'Download album', onPress: () => void downloadAlbum(album).catch(orAlert('Not saved')) }] : []),
		],
	};
}

// ---- Pieces ----

function Cover({ url, size, icon = 'album', round = false }: { url: string | null | undefined; size: number; icon?: IconName; round?: boolean }) {
	const theme = useAppTheme();
	const [broken, setBroken] = useState<string | null>(null);
	const uri = coverUri(url);
	return (
		<View style={{ width: size, height: size, borderRadius: round ? size / 2 : 8, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surface }}>
			<Icon name={icon} size={Math.min(48, size / 2)} color={theme.muted} />
			{uri && uri !== broken ? <Image source={{ uri }} onError={() => setBroken(uri)} style={{ position: 'absolute', width: size, height: size }} /> : null}
		</View>
	);
}

function Card({ title, detail, cover, icon, round, width, onPress, onLongPress }: { title: string; detail: string; cover?: string | null; icon?: IconName; round?: boolean; width: number; onPress: () => void; onLongPress?: () => void }) {
	const theme = useAppTheme();
	return (
		<Pressable accessibilityRole="button" accessibilityLabel={`${title}, ${detail}`} onPress={onPress} onLongPress={onLongPress} style={{ width, gap: 2, borderRadius: 8 }}>
			<Cover url={cover} size={width} icon={icon} round={round} />
			<Text numberOfLines={1} style={{ color: theme.text, fontSize: 13, fontWeight: '600', marginTop: 4 }}>{title}</Text>
			<Text numberOfLines={1} style={{ color: theme.muted, fontSize: 12 }}>{detail}</Text>
		</Pressable>
	);
}

function Heading({ children }: { children: string }) {
	const theme = useAppTheme();
	return <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: '700', paddingHorizontal: PADDING, paddingTop: 14, paddingBottom: 8 }}>{children}</Text>;
}

function ShelfRow({ title, children }: { title: string; children: ReactNode }) {
	return (
		<View>
			<Heading>{title}</Heading>
			<ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: GAP, paddingHorizontal: PADDING }}>{children}</ScrollView>
		</View>
	);
}

interface PageProps {
	open: Open;
	show: (menu: Menu) => void;
}
const AlbumCard = ({ album, width, open, show, detail = album.artist }: PageProps & { album: MusicAlbum; width: number; detail?: string }) => (
	<Card title={album.album} detail={detail} cover={album.coverUrl} width={width} onPress={() => open({ name: 'album', hash: album.hash })} onLongPress={() => show(albumMenu(album, open, show))} />
);

function TrackRow({ item, number, items, index, contextId, showAlbum = true, extra, open, show }: PageProps & { item: QueuedTrack; number: number | string; items: QueuedTrack[]; index: number; contextId: string; showAlbum?: boolean; extra?: SheetAction[] }) {
	const theme = useAppTheme();
	const player = usePlayer();
	const account = useAccount();
	const { track, album } = item;
	const title = trackTitle(track);
	const current = player.now?.track.id === track.id && player.contextId === contextId;
	const liked = account.liked.has(track.id);
	const menu = () => show(trackMenu(item, open, show, extra));
	return (
		<View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: PADDING }}>
			<Pressable accessibilityRole="button" accessibilityLabel={`Play ${title}`} onPress={() => (current ? player.toggle() : player.playContext(items, index, contextId))} onLongPress={menu} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingEnd: 6, borderRadius: 8 }}>
				<View style={{ width: 28, alignItems: 'center' }}>{current ? <Icon name={player.isPlaying ? 'volume-high' : 'pause'} size={18} color={theme.accent} /> : <Text style={{ color: theme.muted, fontSize: 13 }}>{number}</Text>}</View>
				<View style={{ flex: 1 }}>
					<Text numberOfLines={1} style={{ color: current ? theme.accent : theme.text, fontSize: 14.5, fontWeight: '500' }}>{title}</Text>
					{showAlbum ? <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 12.5 }}>{album.artist} · {album.album}</Text> : null}
				</View>
				{track.durationMs ? <Text style={{ color: theme.muted, fontSize: 12.5 }}>{formatDuration(track.durationMs / 1000)}</Text> : null}
			</Pressable>
			{account.ready ? <SmallButton icon={liked ? 'heart' : 'heart-outline'} color={liked ? theme.accent : theme.muted} label={liked ? `Remove ${title} from Liked Songs` : `Save ${title} to Liked Songs`} onPress={() => like(item)} /> : null}
			<SmallButton icon="dots-vertical" color={theme.muted} label={`More for ${title}`} onPress={menu} />
		</View>
	);
}
function SmallButton({ icon, label, color, size = 20, disabled, onPress }: { icon: IconName; label: string; color: string; size?: number; disabled?: boolean; onPress: () => void }) {
	return (
		<Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} hitSlop={4} style={{ width: 38, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 8, opacity: disabled ? 0.4 : 1 }}>
			<Icon name={icon} size={size} color={color} />
		</Pressable>
	);
}

/** Cover, name and the buttons over a list of tracks. */
function Head({ title, detail, cover, icon, round, onTitle, children }: { title: string; detail: string; cover?: string | null; icon?: IconName; round?: boolean; onTitle?: () => void; children: ReactNode }) {
	const theme = useAppTheme();
	return (
		<View style={{ flexDirection: 'row', gap: 14, padding: PADDING, alignItems: 'center' }}>
			<Cover url={cover} size={112} icon={icon} round={round} />
			<View style={{ flex: 1, gap: 3 }}>
				<Text accessibilityRole="header" numberOfLines={3} style={{ color: theme.text, fontSize: 19, fontWeight: '700' }}>{title}</Text>
				{onTitle ? <Pressable accessibilityRole="button" accessibilityLabel={detail} onPress={onTitle} style={{ borderRadius: 6 }}><Text numberOfLines={2} style={{ color: theme.accent, fontSize: 13 }}>{detail}</Text></Pressable> : <Text numberOfLines={2} style={{ color: theme.muted, fontSize: 13 }}>{detail}</Text>}
				<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>{children}</View>
			</View>
		</View>
	);
}
function PlayButtons({ items, contextId, name }: { items: QueuedTrack[]; contextId: string; name: string }) {
	const theme = useAppTheme();
	const player = usePlayer();
	const here = player.contextId === contextId && player.now;
	return (
		<>
			<IconButton filled icon={here && player.isPlaying ? 'pause' : 'play'} label={`${here && player.isPlaying ? 'Pause' : 'Play'} ${name}`} color={theme.accent} disabled={!items.length} onPress={() => (here ? player.toggle() : player.playContext(items, 0, contextId))} />
			<IconButton icon="shuffle-variant" label={`Shuffle ${name}`} color={theme.accent} disabled={!items.length} onPress={() => player.shufflePlay(items, contextId)} />
		</>
	);
}

/** Albums in as many columns as fit. */
function AlbumGrid({ albums, header, footer, detail, onEnd, open, show }: PageProps & { albums: MusicAlbum[]; header?: ReactElement; footer?: ReactElement; detail?: (album: MusicAlbum) => string; onEnd?: () => void }) {
	const [width, setWidth] = useState(0);
	const columns = Math.max(2, Math.floor((width - 2 * PADDING + GAP) / (140 + GAP)));
	const card = Math.floor((width - 2 * PADDING - GAP * (columns - 1)) / columns);
	return (
		<View style={{ flex: 1 }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
			{width ? (
				<FlatList
					key={columns}
					data={albums}
					numColumns={columns}
					keyExtractor={(album) => album.hash}
					keyboardShouldPersistTaps="handled"
					columnWrapperStyle={{ gap: GAP, paddingHorizontal: PADDING }}
					contentContainerStyle={{ gap: GAP, paddingBottom: 24 }}
					ListHeaderComponent={header}
					ListFooterComponent={footer}
					onEndReachedThreshold={1}
					onEndReached={onEnd}
					renderItem={({ item }) => <AlbumCard album={item} width={card} detail={detail?.(item)} open={open} show={show} />}
				/>
			) : null}
		</View>
	);
}

const Loading = () => <ActivityIndicator style={{ marginTop: 32 }} color={useAppTheme().accent} />;
const Failed = ({ error, reload }: { error: string; reload: () => void }) => (error ? <ErrorBanner message={error} actionLabel="Retry" onAction={reload} busy={false} /> : null);

// ---- Pages ----

function HomePage({ open, show }: PageProps) {
	const account = useAccount();
	const player = usePlayer();
	const latest = useRead('new', () => fetchAlbums('recent', 'all', 1, 12));
	const recent = useRead(`recent:${account.ready}`, async () => (account.ready ? account.recentAlbums() : []));
	const [text, setText] = useState('');
	const query = useDebounced(text.trim());
	const albums = (recent.data ?? []).flatMap((album) => catalogAlbum(album) ?? []);
	const { playlists } = account.shelf;
	const resume = !player.isPlaying && player.now ? (contextRoute(player.contextId) ?? { name: 'album' as const, hash: player.now.track.hash }) : null;
	return (
		<>
			<View style={{ paddingHorizontal: PADDING, paddingTop: 8, paddingBottom: 4 }}><SearchField accessibilityLabel="Search music" value={text} onChangeText={setText} placeholder="Artist, album or song" /></View>
			{query ? (
				<SearchPage query={query} open={open} show={show} />
			) : (
				<ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 24 }}>
					<HubRow preferred icon="album" title="Browse" detail={latest.data ? `${count(latest.data.totalAlbums, 'album')}, ${count(latest.data.totalTracks, 'track')}` : 'Every album'} onPress={() => open({ name: 'browse' })} />
					<HubRow icon="music-box-multiple-outline" title="Your library" detail="Playlists, liked songs, albums and artists" onPress={() => open({ name: 'library' })} />
					{resume && player.now ? <ShelfRow title="Jump back in"><Card title={player.now.album.album} detail={player.now.album.artist} cover={player.now.album.coverUrl} width={SHELF_CARD} onPress={() => open(resume)} /></ShelfRow> : null}
					{albums.length ? <ShelfRow title="Recently played">{albums.map((album) => <AlbumCard key={album.mbid} album={album} width={SHELF_CARD} open={open} show={show} />)}</ShelfRow> : null}
					{playlists.length || account.liked.size ? (
						<ShelfRow title="Your playlists">
							{account.liked.size ? <Card title="Liked Songs" detail={count(account.liked.size, 'song')} icon="heart" width={SHELF_CARD} onPress={() => open({ name: 'liked' })} /> : null}
							{playlists.map(({ id, name, trackCount, coverUrl }) => <Card key={id} title={name} detail={count(trackCount, 'song')} cover={coverUrl} icon="playlist-music" width={SHELF_CARD} onPress={() => open({ name: 'playlist', id })} />)}
						</ShelfRow>
					) : null}
					{latest.data ? <ShelfRow title="New in the catalogue">{latest.data.albums.map((album) => <AlbumCard key={album.hash} album={album} width={SHELF_CARD} open={open} show={show} />)}</ShelfRow> : latest.loading ? <Loading /> : null}
					<Failed {...latest} />
				</ScrollView>
			)}
		</>
	);
}

function useDebounced(value: string): string {
	const [settled, setSettled] = useState(value);
	useEffect(() => {
		const timer = setTimeout(() => setSettled(value), value ? 350 : 0);
		return () => clearTimeout(timer);
	}, [value]);
	return settled;
}

function SearchPage({ query, open, show }: PageProps & { query: string }) {
	const found = useRead(`q:${query}`, () => searchMusic(query));
	const songs = found.data?.tracks ?? [];
	if (!found.data) return found.loading ? <Loading /> : <Failed {...found} />;
	const { artists, albums } = found.data;
	return (
		<AlbumGrid
			albums={albums}
			open={open}
			show={show}
			header={
				<View>
					{artists.length ? <ShelfRow title="Artists">{artists.map(({ mbid, name, albumCount, coverUrl }) => <Card key={mbid} title={name} detail={count(albumCount, 'album')} cover={coverUrl} icon="account" round width={96} onPress={() => open({ name: 'artist', mbid })} />)}</ShelfRow> : null}
					{songs.length ? <Heading>Songs</Heading> : null}
					{songs.map((item, index) => <TrackRow key={item.track.id} item={item} number={index + 1} items={songs} index={index} contextId={`search:${query}`} open={open} show={show} />)}
					{albums.length ? <Heading>Albums</Heading> : null}
					{artists.length + songs.length + albums.length ? null : <EmptyState title={`Nothing found for “${query}”`} />}
				</View>
			}
		/>
	);
}

function BrowsePage(props: PageProps) {
	const [type, setType] = useState<AlbumType>('all');
	const [sort, setSort] = useState<AlbumSort>('name');
	const [sorting, setSorting] = useState(false);
	const [more, setMore] = useState<{ key: string; albums: MusicAlbum[]; page: number; hasMore: boolean } | null>(null);
	const [error, setError] = useState('');
	const busy = useRef(false);
	const key = `${sort}:${type}`;
	const first = useRead(key, () => fetchAlbums(sort, type, 1));
	const rest = more?.key === key ? more : null;
	const seen = new Set<string>();
	const albums = [...(first.data?.albums ?? []), ...(rest?.albums ?? [])].filter(({ hash }) => !seen.has(hash) && seen.add(hash));
	const next = async () => {
		if (busy.current || !first.data || !(rest ?? first.data).hasMore) return;
		busy.current = true;
		setError('');
		try {
			const page = (rest?.page ?? 1) + 1;
			const got: AlbumPage = await fetchAlbums(sort, type, page);
			setMore({ key, albums: [...(rest?.albums ?? []), ...got.albums], page, hasMore: got.hasMore });
		} catch (caught) {
			setError(messageOf(caught));
		} finally {
			busy.current = false;
		}
	};
	return (
		<>
			<ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8, padding: PADDING, alignItems: 'center' }}>
				<DropdownChip label={SORTS.find(([id]) => id === sort)![1]} active={false} onPress={() => setSorting(true)} />
				{TYPES.map(([id, label]) => <FilterButton key={id} label={label} active={type === id} onPress={() => setType(id)} />)}
			</ScrollView>
			{first.data ? <AlbumGrid key={key} {...props} albums={albums} onEnd={() => void next()} footer={error ? <ErrorBanner message={error} actionLabel="Retry" onAction={() => void next()} busy={false} /> : (rest ?? first.data).hasMore ? <Loading /> : undefined} /> : first.loading ? <Loading /> : <Failed {...first} />}
			{sorting ? <ActionSheet title="Sort by" onClose={() => setSorting(false)} actions={SORTS.map(([id, label]) => ({ label, checked: sort === id, onPress: () => setSort(id) }))} /> : null}
		</>
	);
}

function AlbumPageView({ hash, open, show }: PageProps & { hash: string }) {
	const theme = useAppTheme();
	const account = useAccount();
	const { data: album, loading, error, reload } = useRead(hash, () => fetchAlbum(hash));
	if (!album) return loading ? <Loading /> : <Failed error={error} reload={reload} />;
	const items = albumItems(album);
	const contextId = `album:${hash}`;
	const discs = new Set(album.tracks.map(({ disc }) => disc ?? 1)).size > 1;
	const saved = account.isSaved(album.mbid);
	return (
		<FlatList
			style={{ flex: 1 }}
			data={items}
			keyExtractor={({ track }) => track.id}
			contentContainerStyle={{ paddingBottom: 24 }}
			ListHeaderComponent={
				<>
					<Head title={album.album} detail={album.artist} cover={album.coverUrl} onTitle={() => open(artistRoute(album))}>
						<PlayButtons items={items} contextId={contextId} name={album.album} />
						{account.ready ? <IconButton icon={saved ? 'check' : 'plus'} label={saved ? 'Remove from Your Library' : 'Save to Your Library'} color={theme.accent} onPress={() => saveAlbum(album)} /> : null}
						<IconButton icon="dots-vertical" label={`More for ${album.album}`} color={theme.muted} onPress={() => show(albumMenu(album, open, show))} />
					</Head>
					<Text style={{ color: theme.muted, fontSize: 12.5, paddingHorizontal: PADDING, paddingBottom: 6 }}>{[album.year, album.primaryType, count(album.tracks.length, 'track'), formatBytes(album.totalBytes), album.pack && 'Box set or discography', ...(album.genres ?? []).slice(0, 3)].filter(Boolean).join(' · ')}</Text>
				</>
			}
			renderItem={({ item, index }) => (
				<>
					{discs && (index === 0 || (items[index - 1].track.disc ?? 1) !== (item.track.disc ?? 1)) ? <Heading>{`Disc ${item.track.disc ?? 1}`}</Heading> : null}
					<TrackRow item={item} number={item.track.trackNumber ?? '·'} items={items} index={index} contextId={contextId} showAlbum={false} open={open} show={show} />
				</>
			)}
		/>
	);
}

function ArtistPage({ mbid, open, show }: PageProps & { mbid: string }) {
	const account = useAccount();
	const { data, loading, error, reload } = useRead(mbid, () => fetchArtist(mbid));
	const popular = useRead(`popular:${mbid}`, () => fetchPopular(mbid));
	const [type, setType] = useState<AlbumType>('all');
	if (!data) return loading ? <Loading /> : <Failed error={error} reload={reload} />;
	const { name } = data.artist;
	const songs = (popular.data ?? []).flatMap((row) => rowItem(row) ?? []);
	const following = account.isFollowed(mbid);
	const typeOf = (album: MusicAlbum) => (album.primaryType ?? 'album').toLowerCase();
	const types = TYPES.filter(([id]) => id === 'all' || data.albums.some((album) => typeOf(album) === id));
	return (
		<AlbumGrid
			open={open}
			show={show}
			albums={data.albums.filter((album) => type === 'all' || typeOf(album) === type)}
			detail={(album) => [album.year, album.primaryType].filter(Boolean).join(' · ')}
			header={
				<View>
					<Head title={name} detail={count(data.albums.length, 'album')} cover={data.albums.find((album) => album.coverUrl)?.coverUrl} icon="account" round>
						{songs.length ? <PlayButtons items={songs} contextId={`artist:${mbid}:popular`} name={name} /> : null}
						{account.ready ? <FilterButton label={following ? 'Following' : 'Follow'} active={following} onPress={() => void account.follow(mbid, name, !following).catch(orAlert('Not changed'))} /> : null}
					</Head>
					{songs.length ? <Heading>Popular</Heading> : null}
					{songs.map((item, index) => <TrackRow key={item.track.id} item={item} number={index + 1} items={songs} index={index} contextId={`artist:${mbid}:popular`} open={open} show={show} />)}
					<Heading>Discography</Heading>
					{types.length > 2 ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: PADDING, paddingBottom: 4 }}>{types.map(([id, label]) => <FilterButton key={id} label={label} active={type === id} onPress={() => setType(id)} />)}</View> : null}
				</View>
			}
		/>
	);
}

/** The account's own pages wait for its library, or say why there is none. */
function Signed({ children }: { children: ReactNode }) {
	const account = useAccount();
	if (account.ready) return <>{children}</>;
	return account.error ? <ErrorBanner message={account.error} actionLabel="Retry" onAction={() => void account.open(true)} busy={false} /> : <Loading />;
}

function LikedPageView({ open, show }: PageProps) {
	const theme = useAppTheme();
	const account = useAccount();
	const [pages, setPages] = useState<{ rows: PlaylistDetail['tracks'] | Awaited<ReturnType<typeof account.likedPage>>['items']; page: number; hasMore: boolean } | null>(null);
	const [error, setError] = useState('');
	const busy = useRef(false);
	const load = useCallback(async (page: number) => {
		if (busy.current) return;
		busy.current = true;
		setError('');
		try {
			const got = await musicAccount.likedPage(page);
			setPages((before) => ({ rows: page > 1 && before ? [...before.rows, ...got.items] : got.items, page, hasMore: got.hasMore }));
		} catch (caught) {
			setError(messageOf(caught));
		} finally {
			busy.current = false;
		}
	}, []);
	useEffect(() => void load(1), [load]);
	if (!pages) return error ? <Failed error={error} reload={() => void load(1)} /> : <Loading />;
	// One unliked here goes at once; one whose file left the catalogue cannot play.
	const items = pages.rows.flatMap((row) => (account.liked.has(`${row.hash}-${row.fileId}`) ? (rowItem(row) ?? []) : []));
	const gone = pages.rows.filter((row) => !row.track).length;
	return (
		<FlatList
			style={{ flex: 1 }}
			data={items}
			keyExtractor={({ track }) => track.id}
			onEndReachedThreshold={1}
			onEndReached={() => pages.hasMore && void load(pages.page + 1)}
			ListHeaderComponent={<Head title="Liked Songs" detail={[count(account.liked.size, 'song'), gone && `${gone} not available any more`].filter(Boolean).join(' · ')} icon="heart"><PlayButtons items={items} contextId="liked" name="Liked Songs" /></Head>}
			ListEmptyComponent={<EmptyState title="No liked songs yet" />}
			ListFooterComponent={error ? <Failed error={error} reload={() => void load(pages.page + 1)} /> : pages.hasMore ? <ActivityIndicator color={theme.accent} /> : undefined}
			renderItem={({ item, index }) => <TrackRow item={item} number={index + 1} items={items} index={index} contextId="liked" open={open} show={show} />}
		/>
	);
}

function PlaylistPage({ id, open, show, leave }: PageProps & { id: string; leave: () => void }) {
	const theme = useAppTheme();
	const account = useAccount();
	const { data, loading, error, reload } = useRead(id, () => account.playlist(id));
	const [edited, setEdited] = useState<PlaylistDetail['tracks'] | null>(null);
	const [name, setName] = useState<string | null>(null);
	useEffect(() => setEdited(null), [data]);
	if (!data) return loading ? <Loading /> : <Failed error={error} reload={reload} />;
	const summary = account.shelf.playlists.find((each) => each.id === id);
	const title = summary?.name ?? data.name;
	const entries = edited ?? data.tracks;
	const playable = entries.flatMap((entry) => { const item = rowItem(entry); return item ? [{ entry, item }] : []; });
	const items = playable.map(({ item }) => item);
	const contextId = `playlist:${id}`;
	const change = (next: PlaylistDetail['tracks'], ask: Promise<void>) => {
		setEdited(next);
		ask.catch((caught: unknown) => {
			setEdited(entries);
			Alert.alert('Playlist not changed', messageOf(caught));
		});
	};
	const move = (at: number, by: number) => {
		const next = [...entries];
		const [entry] = next.splice(at, 1);
		next.splice(at + by, 0, entry);
		change(next, account.reorderPlaylist(id, next.map((each) => each.id)));
	};
	const rename = async () => {
		const typed = name?.trim();
		setName(null);
		if (typed && typed !== title) await account.renamePlaylist(id, typed).catch(orAlert('Not renamed'));
	};
	const extra = (at: number): SheetAction[] => [
		...(at > 0 ? [{ label: 'Move up', onPress: () => move(at, -1) }] : []),
		...(at < entries.length - 1 ? [{ label: 'Move down', onPress: () => move(at, 1) }] : []),
		{ label: 'Remove from this playlist', destructive: true, onPress: () => change(entries.filter((_, index) => index !== at), account.removeFromPlaylist(id, entries[at].id)) },
	];
	const menu: Menu = {
		title,
		actions: [
			{ label: 'Rename', onPress: () => setName(title) },
			{ label: 'Add to queue', onPress: () => musicPlayer.addToQueue(items) },
			{ label: 'Delete', destructive: true, onPress: () => confirmNativeAction('Delete this playlist?', title, () => void account.deletePlaylist(id).then(leave, orAlert('Not deleted')), 'Delete') },
		],
	};
	return (
		<FlatList
			style={{ flex: 1 }}
			data={entries}
			keyExtractor={(entry) => entry.id}
			keyboardShouldPersistTaps="handled"
			contentContainerStyle={{ paddingBottom: 24 }}
			ListHeaderComponent={
				<>
					<Head title={title} detail={count(entries.length, 'song')} cover={summary?.coverUrl ?? data.coverUrl} icon="playlist-music">
						<PlayButtons items={items} contextId={contextId} name={title} />
						<IconButton icon="dots-vertical" label={`More for ${title}`} color={theme.muted} onPress={() => show(menu)} />
					</Head>
					{name === null ? null : (
						<View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: PADDING, paddingBottom: 8, alignItems: 'center' }}>
							<View style={{ flex: 1 }}><TextField autoFocus={!Platform.isTV} accessibilityLabel="Playlist name" value={name} onChangeText={setName} maxLength={200} onSubmitEditing={() => void rename()} returnKeyType="done" style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.input }]} /></View>
							<IconButton icon="check" label="Rename" color={theme.accent} filled onPress={() => void rename()} />
						</View>
					)}
				</>
			}
			ListEmptyComponent={<EmptyState title="Nothing in it yet" detail="Add songs from their ⋮ menu." />}
			renderItem={({ item: entry, index }) => {
				const at = playable.findIndex((each) => each.entry === entry);
				if (at >= 0) return <TrackRow item={playable[at].item} number={index + 1} items={items} index={at} contextId={contextId} extra={extra(index)} open={open} show={show} />;
				return (
					<View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: PADDING }}>
						<Text style={{ width: 28, textAlign: 'center', color: theme.muted, fontSize: 13 }}>{index + 1}</Text>
						<Text numberOfLines={1} style={{ flex: 1, color: theme.muted, fontSize: 14 }}>{entry.album ? `${entry.album.artist} · ${entry.album.album}` : 'Song'} · not available any more</Text>
						<SmallButton icon="close" label="Remove from this playlist" color={theme.muted} onPress={() => extra(index).at(-1)!.onPress()} />
					</View>
				);
			}}
		/>
	);
}

function LibraryPage({ open }: PageProps) {
	const account = useAccount();
	const [kind, setKind] = useState<'playlists' | 'albums' | 'artists'>('playlists');
	const [text, setText] = useState('');
	const [byName, setByName] = useState(false);
	const { playlists, albums, artists } = account.shelf;
	const all = {
		playlists: [...(account.liked.size ? [{ key: 'liked', icon: 'heart' as IconName, title: 'Liked Songs', detail: count(account.liked.size, 'song'), cover: null as string | null, page: { name: 'liked' } as MusicPage | null }] : []), ...playlists.map(({ id, name, trackCount, coverUrl }) => ({ key: id, icon: 'playlist-music' as IconName, title: name, detail: count(trackCount, 'song'), cover: coverUrl, page: { name: 'playlist', id } as MusicPage | null }))],
		albums: albums.map(({ mbid, album }) => ({ key: mbid, icon: 'album' as IconName, title: album?.album ?? 'Album', detail: album?.hash ? album.artist : 'Not available any more', cover: album?.coverUrl ?? null, page: (album?.hash ? { name: 'album', hash: album.hash } : null) as MusicPage | null })),
		artists: artists.map(({ artistMbid, name }) => ({ key: artistMbid, icon: 'account' as IconName, title: name ?? 'Artist', detail: 'Artist', cover: null, page: { name: 'artist', mbid: artistMbid } as MusicPage | null })),
	}[kind];
	const word = text.trim().toLowerCase();
	const rows = all.filter(({ title, detail }) => `${title} ${detail}`.toLowerCase().includes(word));
	if (byName) rows.sort((a, b) => a.title.localeCompare(b.title));
	const theme = useAppTheme();
	return (
		<FlatList
			style={{ flex: 1 }}
			data={rows}
			keyExtractor={(row) => row.key}
			keyboardShouldPersistTaps="handled"
			contentContainerStyle={{ paddingBottom: 24 }}
			ListHeaderComponent={
				<View style={{ padding: PADDING, gap: 8 }}>
					<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
						{(['playlists', 'albums', 'artists'] as const).map((id) => <FilterButton key={id} label={id[0].toUpperCase() + id.slice(1)} active={kind === id} onPress={() => setKind(id)} />)}
						<FilterButton label={byName ? 'A–Z' : 'Recent'} icon="swap-vertical" active={false} onPress={() => setByName(!byName)} accessibilityLabel="Change the order" />
					</View>
					{all.length > 8 ? <SearchField accessibilityLabel="Search your library" value={text} onChangeText={setText} placeholder="Search your library" /> : null}
					{kind === 'playlists' ? <Pressable accessibilityRole="button" accessibilityLabel="New playlist" onPress={() => void account.createPlaylist().then(({ id }) => open({ name: 'playlist', id }), orAlert('Could not create the playlist'))} style={[styles.outlineButton, { alignSelf: 'flex-start', borderColor: theme.accent }]}><Text style={[styles.outlineButtonText, { color: theme.accent }]}>New playlist</Text></Pressable> : null}
				</View>
			}
			ListEmptyComponent={<EmptyState title={word ? `Nothing found for “${text.trim()}”` : `No ${kind} yet`} />}
			renderItem={({ item }) => (
				<Pressable accessibilityRole="button" accessibilityLabel={`${item.title}, ${item.detail}`} disabled={!item.page} onPress={() => item.page && open(item.page)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: PADDING, paddingVertical: 6, opacity: item.page ? 1 : 0.5 }}>
					<Cover url={item.cover} size={48} icon={item.icon} round={kind === 'artists'} />
					<View style={{ flex: 1 }}>
						<Text numberOfLines={1} style={{ color: theme.text, fontSize: 14.5, fontWeight: '600' }}>{item.title}</Text>
						<Text numberOfLines={1} style={{ color: theme.muted, fontSize: 12.5 }}>{item.detail}</Text>
					</View>
				</Pressable>
			)}
		/>
	);
}

/** The position, which a tap moves. A remote has the 10-second buttons instead. */
function Clock() {
	const theme = useAppTheme();
	useSyncExternalStore(musicPlayer.subscribeProgress, musicPlayer.getProgress);
	const width = useRef(1);
	const { position } = musicPlayer;
	const duration = musicPlayer.duration || (musicPlayer.now?.track.durationMs ?? 0) / 1000;
	return (
		<View style={{ alignSelf: 'stretch', paddingHorizontal: 24 }}>
			<Pressable focusable={false} accessibilityRole="adjustable" accessibilityLabel="Position" onLayout={(event) => (width.current = event.nativeEvent.layout.width || 1)} onPress={(event) => musicPlayer.seek((event.nativeEvent.locationX / width.current) * duration)} style={{ height: 28, justifyContent: 'center' }}>
				<View pointerEvents="none" style={{ height: 4, borderRadius: 2, backgroundColor: theme.border }}><View style={{ height: 4, borderRadius: 2, backgroundColor: theme.accent, width: `${duration ? Math.min(100, (position / duration) * 100) : 0}%` }} /></View>
			</Pressable>
			<View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
				<Text style={{ color: theme.muted, fontSize: 12 }}>{formatDuration(position)}</Text>
				<Text style={{ color: theme.muted, fontSize: 12 }}>{formatDuration(duration)}</Text>
			</View>
		</View>
	);
}

function PlayingPage({ open, show }: PageProps) {
	const theme = useAppTheme();
	const player = usePlayer();
	const account = useAccount();
	const { now, upNext } = player;
	if (!now) return <EmptyState title="Nothing is playing" />;
	const liked = account.liked.has(now.track.id);
	const queueMenu = (item: QueuedTrack, at: number): Menu => ({
		title: trackTitle(item.track),
		detail: `${item.album.artist} · ${item.album.album}`,
		actions: [
			...(at > 0 ? [{ label: 'Move up', onPress: () => player.move(at, at - 1) }, { label: 'Play next', onPress: () => player.move(at, 0) }] : []),
			...(at < upNext.length - 1 ? [{ label: 'Move down', onPress: () => player.move(at, at + 1) }] : []),
			{ label: 'Remove from queue', destructive: true, onPress: () => player.removeAt(at) },
		],
	});
	return (
		<FlatList
			style={{ flex: 1 }}
			data={upNext}
			keyExtractor={(item, index) => `${index}:${item.track.id}`}
			contentContainerStyle={{ paddingBottom: 24 }}
			ListHeaderComponent={
				<View style={{ alignItems: 'center', gap: 8, paddingTop: 12 }}>
					<Cover url={now.album.coverUrl} size={Platform.isTV ? 140 : 220} />
					<Text numberOfLines={2} style={{ color: theme.text, fontSize: 18, fontWeight: '700', textAlign: 'center', paddingHorizontal: PADDING }}>{trackTitle(now.track)}</Text>
					<Pressable accessibilityRole="button" accessibilityLabel={`${now.album.artist}, ${now.album.album}`} onPress={() => open({ name: 'album', hash: now.track.hash })} style={{ borderRadius: 6 }}><Text numberOfLines={1} style={{ color: theme.muted, fontSize: 13.5 }}>{now.album.artist} · {now.album.album}</Text></Pressable>
					{player.error ? <Text style={{ color: theme.danger, fontSize: 13, textAlign: 'center', paddingHorizontal: PADDING }}>{player.error}</Text> : null}
					<Clock />
					<View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
						<SmallButton icon="shuffle-variant" label={player.isShuffled ? 'Shuffle is on' : 'Shuffle is off'} color={player.isShuffled ? theme.accent : theme.muted} onPress={() => player.toggleShuffle()} />
						<SmallButton icon="rewind-10" size={24} label="Back 10 seconds" color={theme.text} onPress={() => player.seek(player.position - 10)} />
						<SmallButton icon="skip-previous" size={30} label="Previous track" color={theme.text} onPress={() => player.previous()} />
						<IconButton filled icon={player.isPlaying ? 'pause' : 'play'} label={player.isPlaying ? 'Pause' : 'Play'} color={theme.accent} onPress={() => player.toggle()} />
						<SmallButton icon="skip-next" size={30} label="Next track" color={theme.text} onPress={() => player.next()} />
						<SmallButton icon="fast-forward-10" size={24} label="Forward 10 seconds" color={theme.text} onPress={() => player.seek(player.position + 10)} />
						<SmallButton icon={player.repeatMode === 'one' ? 'repeat-once' : 'repeat'} label={`Repeat: ${player.repeatMode}`} color={player.repeatMode === 'off' ? theme.muted : theme.accent} onPress={() => player.cycleRepeat()} />
					</View>
					<View style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch', paddingHorizontal: PADDING }}>
						<Text accessibilityRole="header" style={{ flex: 1, color: theme.text, fontSize: 16, fontWeight: '700' }}>Up next</Text>
						{account.ready ? <SmallButton icon={liked ? 'heart' : 'heart-outline'} label={liked ? 'Remove from Liked Songs' : 'Save to Liked Songs'} color={liked ? theme.accent : theme.muted} onPress={() => like(now)} /> : null}
						<SmallButton icon="dots-vertical" label="More for this track" color={theme.muted} onPress={() => show(trackMenu(now, open, show, [{ label: 'Clear the queue', destructive: true, onPress: () => player.clear() }]))} />
					</View>
				</View>
			}
			ListEmptyComponent={<Text style={{ color: theme.muted, fontSize: 13, paddingHorizontal: PADDING }}>Nothing</Text>}
			renderItem={({ item, index }) => (
				<View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: PADDING }}>
					<Pressable accessibilityRole="button" accessibilityLabel={`Play ${trackTitle(item.track)}`} onPress={() => player.playAt(index)} onLongPress={() => show(queueMenu(item, index))} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, borderRadius: 8 }}>
						<Cover url={item.album.coverUrl} size={36} />
						<View style={{ flex: 1 }}>
							<Text numberOfLines={1} style={{ color: theme.text, fontSize: 14.5 }}>{trackTitle(item.track)}</Text>
							<Text numberOfLines={1} style={{ color: theme.muted, fontSize: 12.5 }}>{item.album.artist}</Text>
						</View>
					</Pressable>
					<SmallButton icon="dots-vertical" label={`More for ${trackTitle(item.track)}`} color={theme.muted} onPress={() => show(queueMenu(item, index))} />
				</View>
			)}
		/>
	);
}

/** What plays, at the foot of every music page. */
function Bar({ open }: { open: Open }) {
	const theme = useAppTheme();
	const player = usePlayer();
	const { now } = player;
	if (!now) return null;
	return (
		<View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 5, borderTopWidth: 1, borderTopColor: theme.border, backgroundColor: theme.surface }}>
			<Pressable accessibilityRole="button" accessibilityLabel={`Now playing: ${trackTitle(now.track)}`} onPress={() => open({ name: 'playing' })} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 8 }}>
				<Cover url={now.album.coverUrl} size={42} />
				<View style={{ flex: 1 }}>
					<Text numberOfLines={1} style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>{trackTitle(now.track)}</Text>
					<Text numberOfLines={1} style={{ color: player.error ? theme.danger : theme.muted, fontSize: 12.5 }}>{player.error || now.album.artist}</Text>
				</View>
			</Pressable>
			{player.isLoading ? <ActivityIndicator size="small" color={theme.accent} /> : null}
			<SmallButton icon="skip-previous" size={26} label="Previous track" color={theme.text} onPress={() => player.previous()} />
			<SmallButton icon={player.isPlaying ? 'pause' : 'play'} size={30} label={player.isPlaying ? 'Pause' : 'Play'} color={theme.text} onPress={() => player.toggle()} />
			<SmallButton icon="skip-next" size={26} label="Next track" color={theme.text} onPress={() => player.next()} />
		</View>
	);
}
function SavingBar() {
	const theme = useAppTheme();
	const status = useSyncExternalStore(watchSaving, () => saving.status);
	if (!status) return null;
	return (
		<View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: PADDING, paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
			<Text numberOfLines={1} style={{ flex: 1, color: theme.muted, fontSize: 13 }}>{status}</Text>
			<Pressable accessibilityRole="button" accessibilityLabel="Stop download" onPress={() => saving.stop?.abort()} style={[styles.outlineButton, { borderColor: theme.border }]}><Text style={[styles.outlineButtonText, { color: theme.text }]}>Stop</Text></Pressable>
		</View>
	);
}

const TITLES: Partial<Record<MusicPage['name'], string>> = { browse: 'Albums', library: 'Your library', liked: 'Liked Songs', playing: 'Now playing', search: 'Search' };

/** DMM web's /music: the catalogue, its player's queue, and the Real-Debrid account's likes and playlists. */
export function MusicScreen({ route, navigation }: NativeStackScreenProps<RootStackParamList, 'Music'>) {
	const page: MusicPage = route.params ?? { name: 'home' };
	const { snapshot } = useApp();
	const [menu, setMenu] = useState<Menu | null>(null);
	const stack = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
	const title = TITLES[page.name] ?? 'Music';
	const rd = snapshot.connected.rd;
	useLayoutEffect(() => navigation.setOptions({ title }), [navigation, title]);
	useEffect(() => {
		if (rd) openMusic();
	}, [rd]);
	const open: Open = (next) => stack.push('Music', next);
	const props: PageProps = { open, show: setMenu };
	const body = () => {
		switch (page.name) {
			case 'home': return <HomePage {...props} />;
			case 'browse': return <BrowsePage {...props} />;
			case 'search': return <SearchPage {...props} query={page.q} />;
			case 'album': return <AlbumPageView {...props} hash={page.hash} />;
			case 'artist': return <ArtistPage {...props} mbid={page.mbid} />;
			case 'playing': return <PlayingPage {...props} />;
			case 'liked': return <Signed><LikedPageView {...props} /></Signed>;
			case 'library': return <Signed><LibraryPage {...props} /></Signed>;
			case 'playlist': return <Signed><PlaylistPage {...props} id={page.id} leave={() => navigation.goBack()} /></Signed>;
		}
	};
	return (
		<Screen edges={edges}>
			<TvHeading title={title} />
			{rd ? null : <ErrorBanner message="Music plays through Real-Debrid." actionLabel="Log in" onAction={() => navigation.navigate('Main', { screen: 'Accounts' })} busy={false} />}
			<View style={{ flex: 1 }}>{body()}</View>
			<SavingBar />
			{page.name === 'playing' ? null : <Bar open={open} />}
			{menu ? <ActionSheet key={menu.title} {...menu} onClose={() => setMenu(null)} /> : null}
		</Screen>
	);
}
