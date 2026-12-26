import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useApp } from '../AppContext';
import { bookOutcome, collectionName, downloadBook, fetchBookCounts, groupCopies, searchBooks, sourceName, type AudioBookResult, type BookKind, type BookProvider, type BookResult, type BookSource, defaultSend } from '../books';
import { formatBytes } from '../core';
import { PROVIDER_META } from '../model';
import type { RootStackParamList } from '../navigation';
import { canSaveFiles, pickFolder, rangeBytes, saveChecked } from '../saveFiles';
import { useAppTheme } from '../theme';
import { EmptyState, ErrorBanner, FillList, FilterButton, Icon, IconButton, Pressable, Screen, styles, TextField, type IconName } from '../ui';
import { audioBookMagnet } from '../web/services/books/audiobookMagnet';
import { findOpenPdf, parseDoi } from '../web/services/books/doi';
import { webPrefs } from '../webPrefs';
import { useRead } from './ExploreScreen';
import { TvHeading } from './ListsScreen';
import { QrSheet } from './QrSheet';
import { whileSame } from '../dmmCall';

const edges: Array<'top' | 'bottom'> = Platform.isTV ? ['top', 'bottom'] : ['bottom'];
const PADDING = 12;
const COUNTED: [BookProvider, string][] = [['tb', 'TorBox'], ['pm', 'Premiumize and Offcloud'], ['rd', 'Real-Debrid'], ['ad', 'AllDebrid']];
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const none = () => () => undefined;
const zero = () => 0;

/** DMM web's /books, for sponsors: ebooks saved from the user's own provider, audiobooks added to it, papers by DOI. */
export function BooksScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Books'>) {
	const theme = useAppTheme();
	const { snapshot, sponsor, addMany, loginForDmm, loginScope } = useApp();
	useSyncExternalStore(sponsor?.subscribe ?? none, sponsor?.getVersion ?? zero);
	const [kind, setKind] = useState<BookKind>('ebook');
	const [query, setQuery] = useState('');
	const [found, setFound] = useState<{ query: string; page: number; hasMore: boolean; books: BookResult[]; audio: AudioBookResult[] } | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState('');
	const [busy, setBusy] = useState('');
	const [status, setStatus] = useState('');
	const counts = useRead('counts', fetchBookCounts);
	const run = useRef(0);
	const stop = useRef<AbortController | null>(null);
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			stop.current?.abort();
		};
	}, []);

	const search = async (text: string, page: number, of: BookKind) => {
		const mine = ++run.current;
		setLoading(true);
		setError('');
		try {
			const token = await sponsor?.token();
			if (!token) throw new Error('This sponsorship is not active right now.');
			const got = await searchBooks(of, text, page, token);
			// A slower answer to an earlier search is dropped.
			if (mine !== run.current || !mounted.current) return;
			setFound((before) => {
				const kept = page && before ? before : { books: [], audio: [] };
				return { query: text, page, hasMore: got.hasMore, books: of === 'ebook' ? [...kept.books, ...(got.results as BookResult[])] : [], audio: of === 'audio' ? [...kept.audio, ...(got.results as AudioBookResult[])] : [] };
			});
		} catch (caught) {
			if (mine === run.current && mounted.current) setError(messageOf(caught));
		} finally {
			if (mine === run.current && mounted.current) setLoading(false);
		}
	};
	const submit = () => query.trim() && void search(query.trim(), 0, kind);
	const switchKind = (next: BookKind) => {
		if (next === kind) return;
		run.current++;
		setKind(next);
		setFound(null);
		setLoading(false);
		setError('');
		if (query.trim()) void search(query.trim(), 0, next);
	};

	const download = async (sources: BookSource[], chosen: BookSource) => {
		if (busy) return;
		const controller = new AbortController();
		stop.current = controller;
		try {
			// The folder first: nothing is added to a provider for a book with nowhere to go.
			const folder = await pickFolder();
			if (!folder) return;
			const still = loginScope('dmm', 'tb', 'pm', 'ad', 'rd');
			const sponsorToken = await sponsor?.token();
			if (!sponsorToken) throw new Error('This sponsorship is not active right now.');
			setStatus('Preparing…');
			const left: BookProvider[] = [];
			const saving = downloadBook(sources, chosen, (provider) => snapshot.connected[provider], {
				sponsorToken,
				send: whileSame(still, defaultSend),
				still,
				token: async (provider) => (await loginForDmm(provider)).token,
				signal: controller.signal,
				read: rangeBytes,
				save: (file, fill, check) => saveChecked(folder, file, fill as Parameters<typeof saveChecked>[2], check, (bytes) => mounted.current && setStatus(`${formatBytes(bytes)} of ${formatBytes(chosen.copy.size)}`), controller.signal),
				warn: (provider) => void left.push(provider),
				onSource: (source, previous) => {
					if (controller.signal.aborted) throw new Error('Stopped');
					if (!mounted.current) return;
					setBusy(sourceId(source));
					setStatus(previous ? `${sourceName(previous)} failed, trying ${sourceName(source)}…` : 'Preparing…');
				},
			});
			const outcome = await bookOutcome(saving, left, controller.signal);
			if (outcome) Alert.alert(...outcome);
		} catch (caught) {
			if (!controller.signal.aborted) Alert.alert('Not saved', messageOf(caught));
		} finally {
			stop.current = null;
			if (mounted.current) {
				setBusy('');
				setStatus('');
			}
		}
	};
	const addAudio = async (book: AudioBookResult, provider: 'tb' | 'pm') => {
		if (busy) return;
		setBusy(`audio:${book.id}:${provider}`);
		const label = PROVIDER_META[provider].label;
		try {
			// Settings' cached-only TorBox adds hold here too.
			const result = await addMany(provider, [{ kind: 'magnet', magnet: audioBookMagnet(book), hash: book.btih }], { cachedOnly: provider === 'tb' && webPrefs.on('tbCacheOnly') });
			if (result.failed.length) throw new Error(result.failed[0].message);
			Alert.alert(`Added to ${label}`, book.title);
		} catch (caught) {
			Alert.alert(`Not added to ${label}`, messageOf(caught));
		} finally {
			if (mounted.current) setBusy('');
		}
	};

	const doi = kind === 'ebook' && found?.query === query.trim() ? parseDoi(found.query) : null;
	const total = counts.data?.[kind];
	const row = (key: string, title: string, details: (string | number | false)[], actions: React.ReactNode) => (
		<View key={key} style={{ paddingHorizontal: PADDING, paddingVertical: 8, gap: 3, borderBottomWidth: 1, borderBottomColor: theme.border }}>
			<Text style={{ color: theme.text, fontSize: 14.5, fontWeight: '600' }}>{title}</Text>
			<Text style={{ color: theme.muted, fontSize: 12.5 }}>{details.filter(Boolean).join(' · ')}</Text>
			<View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 3 }}>{actions}</View>
		</View>
	);
	const missing = <Text style={{ color: theme.muted, fontSize: 12.5 }}>Not cached</Text>;
	const linked = Boolean(sponsor?.apiKey || sponsor?.active);

	return (
		<Screen edges={edges}>
			<TvHeading title="Books" />
			<View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: PADDING, paddingTop: 8 }}>
				<FilterButton label="Ebooks" active={kind === 'ebook'} onPress={() => switchKind('ebook')} />
				<FilterButton label="Audiobooks" active={kind === 'audio'} onPress={() => switchKind('audio')} />
			</View>
			{linked ? (
				<View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: PADDING, paddingVertical: 8 }}>
					<View style={{ flex: 1 }}>
						<TextField accessibilityLabel="Search books" value={query} onChangeText={setQuery} onSubmitEditing={submit} returnKeyType="search" placeholder={kind === 'audio' ? 'Title, author or narrator' : 'Title, author or DOI'} autoCapitalize="none" autoCorrect={false} style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.input }]} />
					</View>
					<IconButton icon="magnify" label="Search" color={theme.accent} filled disabled={loading || !query.trim()} onPress={submit} />
				</View>
			) : (
				<View style={{ padding: PADDING, gap: 10 }}>
					<Text style={{ color: theme.text, fontSize: 14.5 }}>Books are for DMM sponsors.</Text>
					<Pressable accessibilityRole="button" accessibilityLabel="Link DMM API key" onPress={() => navigation.navigate('Prefs')} style={[styles.outlineButton, { alignSelf: 'flex-start', borderColor: theme.accent }]}>
						<Text style={[styles.outlineButtonText, { color: theme.accent }]}>Link your DMM API key</Text>
					</Pressable>
				</View>
			)}
			{error ? <ErrorBanner message={error} actionLabel="Retry" onAction={() => void search(found?.query ?? query.trim(), 0, kind)} busy={loading} /> : null}
			{doi && !loading ? <OpenPaper key={doi} doi={doi} /> : null}
			{status ? (
				<View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: PADDING, paddingBottom: 6 }}>
					<Text style={{ flex: 1, color: theme.muted, fontSize: 13 }}>{status}</Text>
					<Pressable accessibilityRole="button" accessibilityLabel="Stop download" onPress={() => stop.current?.abort()} style={[styles.outlineButton, { borderColor: theme.border }]}><Text style={[styles.outlineButtonText, { color: theme.text }]}>Stop</Text></Pressable>
				</View>
			) : null}
			{!found && !loading && total?.total ? (
				<View style={{ paddingHorizontal: PADDING, paddingTop: 4, gap: 4 }}>
					<Text style={{ color: theme.text, fontSize: 14 }}>{total.total.toLocaleString()} {kind === 'audio' ? 'audiobooks' : 'books and papers'}</Text>
					{COUNTED.filter(([provider]) => total.cached[provider]).map(([provider, label]) => (
						<Text key={provider} style={{ color: theme.muted, fontSize: 13 }}>{total.cached[provider]!.toLocaleString()} cached on {label}</Text>
					))}
				</View>
			) : null}
			{loading && !found ? <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} /> : null}
			{found ? (
				<FillList<ReturnType<typeof groupCopies>[number] | AudioBookResult>
					data={kind === 'audio' ? found.audio : groupCopies(found.books)}
					keyExtractor={(item) => ('book' in item ? `b${item.book.id}` : `a${item.id}`)}
					keyboardShouldPersistTaps="handled"
					contentContainerStyle={{ paddingBottom: 24 }}
					ListEmptyComponent={loading ? undefined : <EmptyState title={`Nothing found for “${found.query}”`} />}
					ListFooterComponent={found.hasMore ? (
						<Pressable accessibilityRole="button" accessibilityLabel="More" disabled={loading} onPress={() => void search(found.query, found.page + 1, kind)} style={[styles.outlineButton, { alignSelf: 'center', marginTop: 12, borderColor: theme.border }]}><Text style={[styles.outlineButtonText, { color: theme.text }]}>{loading ? 'Loading…' : 'More'}</Text></Pressable>
					) : undefined}
					renderItem={({ item }) => {
						if ('book' in item) {
							const { book, sources } = item;
							return row(
								String(book.id),
								book.title,
								[book.author, book.year, book.ext.toUpperCase() || 'PDF/EPUB', book.language, formatBytes(book.size), collectionName(book.collection)],
								!sources.length
									? missing
									: sources.map((source) => {
											const connected = snapshot.connected[source.provider];
											const name = sourceName(source);
											return <Chip key={sourceId(source)} icon={canSaveFiles ? 'download' : undefined} label={busy === sourceId(source) ? `${name}…` : name} color={PROVIDER_META[source.provider].color} disabled={!connected || Boolean(busy)} onPress={() => (canSaveFiles ? void download(sources, source) : Alert.alert(book.title, 'A TV keeps no files. Download it on your phone or computer.'))} accessibilityLabel={connected ? `Download from ${name}` : `Connect ${name} first`} />;
										})
							);
						}
						return row(
							`a${item.id}`,
							item.title,
							[item.authors, item.narrators && `read by ${item.narrators}`, [item.format, item.bitrate].filter(Boolean).join(' '), item.language, item.size > 0 && formatBytes(item.size), item.fileCount > 1 && `${item.fileCount} files`, item.published.slice(0, 4)],
							<>
								{(['tb', 'pm'] as const).map((provider) => {
									const cached = item.cached.includes(provider);
									const id = `audio:${item.id}:${provider}`;
									const label = PROVIDER_META[provider].label;
									return <Chip key={id} icon={cached ? 'lightning-bolt' : 'plus'} label={busy === id ? `${label}…` : label} color={cached ? PROVIDER_META[provider].color : theme.border} disabled={!snapshot.connected[provider] || Boolean(busy)} onPress={() => void addAudio(item, provider)} accessibilityLabel={`Add to ${label}, ${cached ? 'cached' : item.checked ? 'not cached' : 'not checked'}`} />;
								})}
								{item.checked && !item.cached.length ? missing : null}
							</>
						);
					}}
				/>
			) : null}
		</Screen>
	);
}

/** One provider to get a book from, edged in its colour. */
function Chip({ label, icon, color, disabled, onPress, accessibilityLabel }: { label: string; icon?: IconName; color: string; disabled: boolean; onPress: () => void; accessibilityLabel: string }) {
	const theme = useAppTheme();
	return (
		<Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} disabled={disabled} onPress={onPress} style={{ height: 32, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1.5, flexDirection: 'row', alignItems: 'center', gap: 4, borderColor: color, backgroundColor: theme.surface, opacity: disabled ? 0.45 : 1 }}>
			{icon ? <Icon name={icon} size={16} color={theme.text} /> : null}
			<Text style={{ fontSize: 13, fontWeight: '600', color: theme.text }}>{label}</Text>
		</Pressable>
	);
}

const sourceId = ({ copy, provider }: BookSource) => `${copy.id}:${provider}`;

/** An openly published PDF of a paper, asked of OpenAlex only on a tap. A TV shows its address as a QR code. */
function OpenPaper({ doi }: { doi: string }) {
	const theme = useAppTheme();
	const [state, setState] = useState<URL | 'idle' | 'busy' | 'failed' | 'none'>('idle');
	const [qr, setQr] = useState(false);
	const look = () => {
		if (state instanceof URL) return Platform.isTV ? setQr(true) : void Linking.openURL(state.href).catch(() => Alert.alert('No app opens this PDF'));
		setState('busy');
		findOpenPdf(doi).then((url) => setState(url ?? 'none'), () => setState('failed'));
	};
	const label = state instanceof URL ? `Open PDF on ${state.hostname}` : { idle: 'Find an open PDF', busy: 'Asking OpenAlex…', failed: 'OpenAlex did not answer. Try again', none: 'OpenAlex has no open PDF of this paper' }[state];
	return (
		<View style={{ paddingHorizontal: PADDING, paddingBottom: 8 }}>
			<Pressable accessibilityRole="button" accessibilityLabel={label} disabled={state === 'busy' || state === 'none'} onPress={look} style={[styles.outlineButton, { alignSelf: 'flex-start', borderColor: state === 'none' ? theme.border : theme.accent }]}>
				<Text style={[styles.outlineButtonText, { color: state === 'none' ? theme.muted : theme.accent }]}>{label}</Text>
			</Pressable>
			{qr && state instanceof URL ? <QrSheet title={`PDF on ${state.hostname}`} url={state.href} detail="Scan to open it on your phone." onClose={() => setQr(false)} /> : null}
		</View>
	);
}
