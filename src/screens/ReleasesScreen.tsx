import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, FlatList, Linking, Platform, ScrollView, Share, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useApp } from '../AppContext';
import { PROVIDER_META, PROVIDERS, type LibraryItem, type ProviderId } from '../model';
import type { RootStackParamList } from '../navigation';
import { ReleaseSearch, SearchUnavailable, type ReleasePart, type ReleaseTarget } from '../releaseSearch';
import { animeChips, availableOn, fileToPlay, hasCache, heldByHash, playsOn, seasonChips, shownDespiteRd, sizeLine, sorter, videosOf, type CachedProvider, type PartChip } from '../releaseView';
import { animeEntries, animeSite, archiveOn, bestToAdd, cacheNotes, entryLabels, hasVideos, imdbPages, movedCopy, seasonName, seasonNumbers, seedLine, startingQuery, storedStats, stremioPage, toggleVideos, toStats, transferred, videoChips, wordChips, type AnimeEntry } from '../releaseExtras';
import { reportMany, reportRelease, seeders, withLogin, type ReportReason } from '../releaseReports';
import { dmmPageUrl } from '../search';
import { searchToken } from '../searchToken';
import { useAppTheme } from '../theme';
import { hasTerm, toggleTerm } from '../usenetView';
import type { TitleInfo } from '../titles';
import { DMM_ORIGIN } from '../tvLink';
import { magnetForHash } from '../validation';
import { ActionSheet, DropdownChip, EmptyState, ErrorBanner, FilterButton, Icon, Pressable, Screen, SearchField, styles, type SheetAction } from '../ui';
import type { SearchResult } from '../web/services/mediasearch';
import { matchesAnimeEpisodeFilter, type AnimeEpisodeFilter } from '../web/utils/animeEpisodes';
import { hasAvailabilityToken, toggleAvailabilityToken } from '../web/utils/availabilityTokens';
import { withOriginalAudio } from '../web/utils/originalAudio';
import { quickSearch } from '../web/utils/quickSearch';
import { chosenRelease, countedReleaseOptions, withRelease, type ReleaseTermKind } from '../web/utils/releaseTokens';
import { hasResolutionToken, RESOLUTIONS, toggleResolutionToken } from '../web/utils/resolutionTokens';
import { torrentBytes } from '../web/utils/results';
import { formatSourceLabel } from '../web/utils/searchSources';
import { audioProbes, coverageOf, probeHashes, subtitleCoverage, type SubtitleCoverage } from '../web/utils/subtitleCoverage';
import { cachedSubtitleLanguages, fetchSubtitleLanguages } from '../web/utils/subtitleLanguageCache';
import { hasTrackToken, type SubtitleFile, type TrackKind } from '../web/utils/subtitleLanguages';
import { chosenLanguage, languageOptions, withLanguage } from '../web/utils/trackLanguageOptions';
import { createTvEpisodeReader, firstUnairedEpisode, matchesTvEpisodeFilter, type TvEpisodeFilter } from '../web/utils/tvEpisodes';
import { dmmFetch } from '../webStubs/dmmFetch';
import { webPrefs } from '../webPrefs';
import { useRead } from './ExploreScreen';
import { useOpenCopy } from './hooks';
import { TvHeading } from './ListsScreen';
import { useAsk } from './RequestsScreen';
import { QrSheet } from './QrSheet';
import { ReleaseInfo } from './ReleaseInfo';
import { SeasonAdderSheet } from './SeasonAdderSheet';
import { SEND_LABEL, useSend } from './TransfersScreen';
import { UsenetReleases } from './UsenetReleases';
import { useCachedAdd } from './useCachedAdd';
import { openStremio, useCast } from './castParts';
import { reportAdd } from '../availabilityReports';
import { clearedToAdd } from '../programGuard';
import { castName, episodesToCast } from '../cast';
import { airedEpisodeCount } from '../web/utils/seasonPacks';
import { addRuns, RUN_BUSY } from '../addRuns';
import { listedSeason, runSeasonPlan, waitOut, type SeasonPlan } from '../seasonAdder';
import { isRdBlockedFilename } from '../web/utils/rdFilenameFilter';
import { isCyrillicLed } from '../web/utils/cyrillicLed';
import { whileSame } from '../dmmCall';

const edges: Array<'top' | 'bottom'> = Platform.isTV ? ['top', 'bottom'] : ['bottom'];
const PADDING = 12;
const SHORT = { rd: 'RD', ad: 'AD', tb: 'TB', pm: 'PM', oc: 'OC', dl: 'DL', pt: 'PT' } as const;
const SELECTS: [ReleaseTermKind, string][] = [['size', 'Size'], ['quality', 'Quality'], ['codec', 'Codec'], ['hdr', 'HDR']];
/** An add shows in the provider's list within seconds; past this it is downloading, or the provider is slow. */
const LISTED_WITHIN_MS = 15_000;

interface ShowFacts extends TitleInfo {
	original_language?: string;
	origin_country?: string[];
	year?: number;
	season_count?: number;
	next_episode_to_air?: { season_number: number; episode_number: number } | null;
	last_episode_to_air?: { season_number: number; episode_number: number } | null;
	episodeCount?: number;
	imdbid?: string;
	has_specials?: boolean;
	/** An anime entry's, from AniDB. */
	type?: string;
	imdbRating?: number;
	digitalReleaseAvailable?: boolean;
	expectedDigitalReleaseDate?: string;
}

const read = async <T,>(path: string): Promise<T> => {
	const res = await dmmFetch(path);
	if (!res.ok) throw new Error(`DMM answered ${res.status} for this title.`);
	return (await res.json()) as T;
};
/** Track languages last as long as the app runs. */
const trackStore = new Map<string, string>();
const trackStorage = { getItem: (key: string) => trackStore.get(key) ?? null, setItem: (key: string, value: string) => void trackStore.set(key, value) };

type Props = NativeStackScreenProps<RootStackParamList, 'Releases'>;

/** What the page needs before it can search: the show's seasons, whether it is anime, an anime entry's IMDb id. */
export function ReleasesScreen({ route, navigation }: Props) {
	const { params } = route;
	const theme = useAppTheme();
	const [season, setSeason] = useState(params.kind === 'tv' ? (params.season ?? 1) : 0);
	const [usenet, setUsenet] = useState(() => params.kind !== 'anime' && webPrefs.get('defaultResultsTab') === 'usenet');
	const [adding, setAdding] = useState(false);
	const [entriesOpen, setEntriesOpen] = useState(false);
	const [qr, setQr] = useState(false);
	const id = params.kind === 'anime' ? params.slug : params.imdbId;
	const facts = useRead(`releases:${id}`, async () => {
		const anidb = params.kind === 'anime' ? /^anidb-(\d+)$/.exec(params.slug)?.[1] : undefined;
		const [info, entries, franchise] = await Promise.all([
			read<ShowFacts>(params.kind === 'anime' ? `/api/info/anime?animeid=${params.slug}` : `/api/info/${params.kind === 'tv' ? 'show' : 'movie'}?imdbid=${params.imdbId}`),
			// The anime entries behind a film or show. Without them a show still searches; its names are only read less well.
			params.kind === 'anime' ? [] : read<unknown>(`/api/anime/by-imdb?imdbids=${params.imdbId}`).then((body) => animeEntries(body, params.imdbId), () => []),
			// The same anime's other seasons and films, each with a page of its own, and the titles they are on IMDb.
			anidb ? read<{ entries?: AnimeEntry[]; imdbIds?: string[] }>(`/api/anime/franchise?anidbid=${anidb}`).catch(() => null) : null,
		]);
		return { info, entries, related: franchise?.entries ?? [], imdbIds: franchise?.imdbIds ?? [] };
	});
	const target = useMemo<ReleaseTarget | null>(() => {
		if (!facts.data) return null;
		const { info, entries } = facts.data;
		const title = info.title && info.title !== 'Unknown' ? info.title : params.title;
		if (params.kind === 'anime') return { kind: 'anime', slug: params.slug, imdbId: /^tt\d+$/.test(info.imdbid ?? '') ? info.imdbid! : '', title };
		if (params.kind === 'movie') return { kind: 'movie', imdbId: params.imdbId, title };
		return { kind: 'season', imdbId: params.imdbId, title, season, episodeCounts: info.season_episode_counts ?? {}, seasonCount: info.season_count ?? 0, anime: entries.length > 0 };
	}, [facts.data, params, season]);
	const seasons = params.kind === 'tv' ? seasonNumbers(facts.data?.info ?? {}) : [];
	const related = entryLabels(facts.data?.related ?? []);
	const entries = entryLabels(facts.data?.entries ?? []);
	const slug = params.kind === 'anime' ? params.slug : '';
	const site = animeSite(slug);
	const rating = Number(facts.data?.info.imdbRating) || 0;
	const pages = params.kind === 'anime' && facts.data ? imdbPages(slug, facts.data.info, { entries: facts.data.related, imdbIds: facts.data.imdbIds }) : [];
	const openEntry = (entry: { slug: string; title: string }) => navigation.push('Releases', { kind: 'anime', slug: entry.slug, title: entry.title });
	return (
		<Screen edges={edges}>
			<TvHeading title={params.title} />
			{params.kind === 'anime' ? (facts.data ? (
				<ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: PADDING, paddingTop: 10 }}>
					{related.length > 1 ? related.map((entry) => <FilterButton key={entry.slug} label={entry.label} accessibilityLabel={entry.title} active={slug === entry.slug} onPress={() => navigation.setParams({ kind: 'anime', slug: entry.slug, title: entry.title })} />) : null}
					{pages.map(({ kind, imdbId }) => <FilterButton key={imdbId} label={`${kind === 'movie' ? 'Movie' : 'Show'} page${pages.length > 1 ? ` ${imdbId}` : ''}`} icon="arrow-right" active={false} onPress={() => navigation.push('Releases', { kind, imdbId, title: facts.data!.info.title || params.title })} />)}
					{site ? <FilterButton label={rating > 0 ? `${site.name} ★ ${rating}` : site.name} accessibilityLabel={rating > 0 ? `${site.name}, rated ${rating}` : site.name} icon="open-in-new" active={false} onPress={() => (Platform.isTV ? setQr(true) : void Linking.openURL(site.url).catch(() => undefined))} /> : null}
				</ScrollView>
			) : null) : (
				<ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: PADDING, paddingTop: 10 }}>
					<FilterButton label={usenet ? 'Usenet' : 'Torrents'} accessibilityLabel={usenet ? 'Usenet, show torrents' : 'Torrents, show Usenet'} icon="swap-horizontal" active onPress={() => setUsenet(!usenet)} />
					{seasons.length > 1 ? seasons.map((number) => <FilterButton key={number} label={seasonName(number)} active={number === season} onPress={() => setSeason(number)} />) : null}
					{seasons.length ? <FilterButton label="Add missing seasons" icon="plus" active={false} onPress={() => setAdding(true)} /> : null}
					{entries.length ? <FilterButton label={entries.length > 1 ? `Anime entries (${entries.length})` : 'Anime page'} icon="arrow-right" active={false} onPress={() => (entries.length > 1 ? setEntriesOpen(true) : openEntry(entries[0]))} /> : null}
				</ScrollView>
			)}
			{facts.error ? <ErrorBanner message={facts.error} actionLabel="Retry" onAction={facts.reload} busy={facts.loading} /> : null}
			{target && facts.data && usenet ? (
				<UsenetReleases key={season} target={{ imdbId: target.imdbId, season: target.kind === 'season' ? target.season : undefined, title: target.title, year: target.kind === 'movie' && facts.data.info.year ? String(facts.data.info.year) : undefined, countries: facts.data.info.origin_country }} show={target.kind === 'season' ? target : undefined} airs={facts.data.info} episode={params.kind === 'tv' && season === params.season ? params.episode : undefined} onTransfers={() => navigation.navigate('Transfers')} />
			) : target && facts.data ? (
				<Results key={target.kind === 'season' ? target.season : id} target={target} facts={facts.data.info} episode={params.kind === 'tv' && season === params.season ? params.episode : undefined} />
			) : facts.error ? null : (
				<ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />
			)}
			{adding && target?.kind === 'season' ? <SeasonAdderSheet show={{ imdbId: target.imdbId, title: target.title, episodeCounts: target.episodeCounts, lastEpisodeToAir: facts.data?.info.last_episode_to_air }} onClose={() => setAdding(false)} /> : null}
			{entriesOpen ? <ActionSheet title="Anime entries" detail="AniDB files each season and film on its own." actions={entries.map((entry) => ({ label: entry.label, onPress: () => openEntry(entry) }))} onClose={() => setEntriesOpen(false)} /> : null}
			{qr && site ? <QrSheet title={site.name} url={site.url} detail="Scan to open it on your phone." onClose={() => setQr(false)} /> : null}
		</Screen>
	);
}

function Results({ target, facts, episode }: { target: ReleaseTarget; facts: ShowFacts; episode?: number }) {
	const theme = useAppTheme();
	const { snapshot, searchLogins, sponsor, addMany, remove, browserState, providerToken, loginScope } = useApp();
	const openCopy = useOpenCopy();
	const { send } = useSend();
	const addCached = useCachedAdd(target.imdbId);
	const { cast } = useCast();
	const [run, setRun] = useState<string | null>(null);
	const stopRun = useRef<AbortController | null>(null);
	useEffect(() => () => stopRun.current?.abort(), []);
	const ask = useAsk();
	useSyncExternalStore(webPrefs.subscribe, webPrefs.getVersion);
	const [part, setPart] = useState<ReleasePart>(episode ?? null);
	const [query, setQuery] = useState(() => startingQuery(target, Number(facts.year)));
	const typed = useDeferredValue(query);
	const [bestFirst, setBestFirst] = useState(true);
	const [sheet, setSheet] = useState<{ title: string; detail?: string; actions: SheetAction[] } | null>(null);
	const [info, setInfo] = useState<{ row: SearchResult; notes: string } | null>(null);
	const [busy, setBusy] = useState<Record<string, string>>({});
	const [unsure, setUnsure] = useState(false);

	const search = useMemo(() => {
		searchToken.identities = searchLogins.identities;
		return new ReleaseSearch(target, { keys: searchLogins.keys, sponsor: async () => (await sponsor?.token()) ?? null, transferred });
	}, [searchLogins, sponsor, target]);
	const state = useSyncExternalStore(search.subscribe, search.getState);
	const [unavailable, setUnavailable] = useState(false);
	useEffect(() => {
		// Asked first, so a DMM that has no search for apps says that rather than listing the addons alone.
		let gone = false;
		searchToken.get().then(
			() => !gone && void search.start(null).then(() => (episode && !gone ? search.pick(episode) : undefined)),
			(error: unknown) => {
				if (gone) return;
				if (error instanceof SearchUnavailable) setUnavailable(true);
				else void search.start(null);
			}
		);
		return () => {
			gone = true;
			search.stop();
		};
	}, [episode, search]);

	// Seeders DMM has on file, for what no service has ready; nothing for the demo login. Never beside a search: they share one limit.
	const withStats = webPrefs.on('includeTrackerStats') && Boolean(target.imdbId) && searchLogins.identities().length > 0;
	const statsAsked = useRef(new Set<string>());
	useEffect(() => {
		if (!withStats || !state.settled) return;
		const wanted = search.getState().rows.filter((row) => !row.trackerStats && !statsAsked.current.has(row.hash) && !PROVIDERS.some((provider) => availableOn(row, provider))).map((row) => row.hash);
		if (!wanted.length) return;
		const controller = new AbortController();
		void storedStats(wanted, target.imdbId, (stats, batch) => {
			batch.forEach((hash) => statsAsked.current.add(hash));
			search.note(new Map([...stats].map(([hash, trackerStats]) => [hash, { trackerStats }])));
		}, { signal: controller.signal });
		return () => controller.abort();
	}, [search, state.settled, target.imdbId, withStats]);

	const reader = useMemo(() => (target.kind === 'season' ? createTvEpisodeReader({ season: target.season, episodeCounts: target.episodeCounts, seasonCount: target.seasonCount, anime: target.anime }) : null), [target]);
	const bestMatch = webPrefs.get('bestMatch').trim();

	// Audio and subtitle languages, asked for once the results have settled.
	const [probes, setProbes] = useState<ReadonlyMap<string, SubtitleFile[]>>(new Map());
	const [languagesAsked, setLanguagesAsked] = useState(false);
	const wantAll = languagesAsked || webPrefs.on('showSubtitleFlags') || [typed, bestFirst ? bestMatch : ''].some((text) => hasTrackToken(text, 'audio') || hasTrackToken(text, 'subs'));
	const wantTracks = wantAll || webPrefs.on('showAudioFlags');
	const remuxMovie = target.kind === 'movie' && wantAll && webPrefs.on('remuxMovieSubtitles') ? target.imdbId : undefined;
	const hashes = useMemo(() => (state.settled && wantTracks ? probeHashes(state.rows, wantAll).map((hash) => hash.toLowerCase()).sort().join(',') : ''), [state.rows, state.settled, wantAll, wantTracks]);
	useEffect(() => {
		if (!hashes) return;
		const controller = new AbortController();
		const deps = { storage: trackStorage, post: withLogin(searchLogins.identities) as typeof fetch, remuxMovie, signal: controller.signal };
		const { known, missing } = cachedSubtitleLanguages(hashes.split(','), deps);
		setProbes(known);
		if (missing.length) {
			void fetchSubtitleLanguages(missing, (answers) => {
				if (controller.signal.aborted) return;
				setProbes((prev) => new Map([...prev, ...[...answers].flatMap(([hash, files]) => (files ? [[hash, files] as const] : []))]));
			}, deps);
		}
		return () => controller.abort();
	}, [hashes, remuxMovie, searchLogins]);
	const scope = useMemo(() => (target.kind === 'season' && reader ? { read: reader, filter: part as TvEpisodeFilter | null, seasonSize: target.episodeCounts[target.season] ?? 0 } : undefined), [part, reader, target]);
	const subs = useMemo(() => subtitleCoverage(state.rows, probes, scope), [probes, scope, state.rows]);
	const audio = useMemo(() => subtitleCoverage(state.rows, withOriginalAudio(state.rows, audioProbes(probes), facts.original_language), scope), [facts.original_language, probes, scope, state.rows]);

	const keep = useCallback((term: string, rows: SearchResult[]) => quickSearch(term, rows, subs, unsure, audio, unsure), [audio, subs, unsure]);
	const byPreference = Boolean(bestMatch) && bestFirst;
	useEffect(() => {
		search.sort = sorter(target, byPreference ? bestMatch : '', keep, facts.episodeCount);
		if (search.getState().settled) search.resort();
	}, [bestMatch, byPreference, facts.episodeCount, search, target, byPreference && (hasTrackToken(bestMatch, 'audio') || hasTrackToken(bestMatch, 'subs')) ? keep : null]);

	const { connected } = snapshot;
	const providers = PROVIDERS.filter((provider) => connected[provider]);
	const hideBlocked = webPrefs.isSet('hideRdBlockedTorrents') ? webPrefs.on('hideRdBlockedTorrents') : connected.rd && providers.length === 1;
	const allowed = useMemo(() => (hideBlocked ? state.rows.filter((row) => shownDespiteRd(row, connected)) : state.rows), [connected, hideBlocked, state.rows]);
	const inPart = useMemo(() => {
		if (part === null) return allowed;
		if (target.kind === 'anime') return allowed.filter((row) => matchesAnimeEpisodeFilter(row.title, part as AnimeEpisodeFilter));
		return reader ? allowed.filter((row) => matchesTvEpisodeFilter(reader(row.title), part as TvEpisodeFilter)) : allowed;
	}, [allowed, part, reader, target.kind]);
	const rowsFor = useCallback((text: string) => keep(text, inPart), [inPart, keep]);
	const shown = useMemo(() => rowsFor(typed), [rowsFor, typed]);
	const chips = useMemo<PartChip[]>(() => {
		if (target.kind === 'anime') return state.animeEpisodes ? animeChips(state.animeEpisodes) : [];
		if (target.kind !== 'season' || !reader) return [];
		return seasonChips(allowed.map((row) => row.title), reader, target.episodeCounts[target.season] ?? 0, firstUnairedEpisode(target.season, facts.next_episode_to_air, facts.last_episode_to_air));
	}, [allowed, facts, reader, state.animeEpisodes, target]);
	const pick = (next: ReleasePart) => {
		const to = next === part ? null : next;
		setPart(to);
		void search.pick(to);
	};

	const held = useMemo(() => heldByHash(snapshot.items), [snapshot.items]);
	const latest = useRef(held);
	latest.current = held;
	const expected = facts.episodeCount || state.animeEpisodes?.episodes.at(-1)?.episode || 0;
	// Counted once the answers are in: every one of them would filter the whole list again.
	const byVideos = useMemo(() => !state.settled ? [] : videoChips(target, expected).map((chip) => ({ ...chip, count: rowsFor(hasVideos(typed, chip.query) ? typed : toggleVideos(typed, chip.query)).length })).filter((chip) => chip.count || hasVideos(typed, chip.query)), [expected, rowsFor, state.settled, target, typed]);
	const byWord = useMemo(() => wordChips(target, facts), [facts, target]);
	const copyOn = (row: SearchResult, provider: ProviderId) => held.get(row.hash.toLowerCase())?.find((item) => item.provider === provider);

	const working = async (row: SearchResult, label: string, title: string, work: () => Promise<void>) => {
		setBusy((all) => ({ ...all, [row.hash]: label }));
		try {
			await work();
		} catch (error) {
			Alert.alert(title, error instanceof Error ? error.message : String(error));
		} finally {
			setBusy(({ [row.hash]: _done, ...rest }) => rest);
		}
	};
	/** False when someone thought better of a release with a program in it. */
	const add = async (row: SearchResult, provider: ProviderId, cachedOnly = false): Promise<boolean> => {
		const made: { id: string; ready?: boolean }[] = [];
		const marked = availableOn(row, provider);
		const still = loginScope(provider);
		const token = await providerToken(provider);
		if (!(await clearedToAdd(provider, token, row.hash))) return false;
		const { failed } = await addMany(provider, [{ kind: 'hash', hash: row.hash }], { cachedOnly: cachedOnly || (provider === 'tb' && webPrefs.on('tbCacheOnly')), still, onAdded: (id, ready) => made.push({ id, ready }) });
		// An add that failed half-way (the file choice, say) shows nothing about the cache.
		for (const { id, ready } of made) if (token && (!failed.length || ready === false)) void reportAdd({ provider, token, hash: row.hash, id, imdbId: target.imdbId, still }, ready, marked);
		if (failed.length) throw new Error(failed[0].message);
		return true;
	};
	/** Adds the release when the library lacks it, then opens its video. */
	const play = (row: SearchResult, provider: ProviderId, name?: string, listed = row) =>
		working(listed, 'Opening…', `Could not play from ${PROVIDER_META[provider].label}`, async () => {
			const find = () => latest.current.get(row.hash.toLowerCase())?.find((item) => item.provider === provider);
			let item: LibraryItem | undefined = find();
			if (!item && !(await add(row, provider, true))) return;
			for (const until = Date.now() + LISTED_WITHIN_MS; (item = find())?.status !== 'finished' && Date.now() < until; ) await new Promise((resolve) => setTimeout(resolve, 300));
			if (item?.status !== 'finished') throw new Error(`It was added, but ${PROVIDER_META[provider].label} does not have it ready yet. It is in your library.`);
			let which = false;
			try {
				await openCopy(item, (files) => {
					const file = fileToPlay(item!, files, target, part, name);
					which = file === null;
					return file ?? undefined;
				});
			} catch (error) {
				if (!which) throw error;
				chooseFile(row, provider);
			}
		});
	const chooseFile = (row: SearchResult, provider: ProviderId) => {
		const videos = videosOf(row);
		if (!videos.length) return Alert.alert('It is in your library', 'Open it there to choose an episode.');
		setSheet({ title: 'Which file?', detail: row.title, actions: videos.map((file) => ({ label: file.filename.split('/').pop()!, onPress: () => void play(row, provider, file.filename) })) });
	};
	const report = (row: SearchResult) => {
		const send = (type: ReportReason) => void working(row, 'Reporting…', 'Could not send the report', async () => {
			const post = whileSame(loginScope(...PROVIDERS), dmmFetch);
			await reportRelease(row.hash, target.kind === 'anime' ? `anime:${target.slug}` : target.imdbId, type, await searchLogins.keys(), post);
			Alert.alert('Reported', 'Thanks. DMM will look at this release.');
		});
		setSheet({
			title: 'What is wrong with it?',
			detail: row.title,
			actions: [
				{ label: 'Pornographic', onPress: () => send('porn') },
				{ label: target.kind === 'movie' ? 'Another film' : 'Another title', onPress: () => send('wrong_imdb') },
				{ label: 'Malware or a program', onPress: () => send('malware') },
				...(target.kind === 'season' ? [{ label: 'Another season', onPress: () => send('wrong_season') }] : []),
			],
		});
	};
	const reportAll = async (type: 'porn' | 'wrong_imdb' | 'wrong_season') => {
		const post = whileSame(loginScope(...PROVIDERS), dmmFetch);
		return reportMany(shown.map((row) => row.hash), target.kind === 'anime' ? `anime:${target.slug}` : target.imdbId, type, await searchLogins.keys(), post);
	};
	const reportShown = () => {
		const ask = (type: 'porn' | 'wrong_imdb' | 'wrong_season', reason: string) => Alert.alert(`Report ${shown.length} releases?`, `Every release listed now is reported as ${reason}.`, [
			{ text: 'Cancel', style: 'cancel' },
			{ text: 'Report', style: 'destructive', onPress: () => void reportAll(type).then(
				(count) => Alert.alert(`${count} of ${shown.length} reported`),
				(error: unknown) => Alert.alert('Could not report them', error instanceof Error ? error.message : String(error))
			) },
		]);
		setSheet({ title: `Report all ${shown.length} listed`, actions: [
			{ label: 'Pornographic', onPress: () => ask('porn', 'pornographic') },
			{ label: target.kind === 'movie' ? 'Another film' : 'Another title', onPress: () => ask('wrong_imdb', 'belonging to another title') },
			...(target.kind === 'season' ? [{ label: 'Another season', onPress: () => ask('wrong_season', 'belonging to another season') }] : []),
		] });
	};
	/** DMM web's cast buttons: a film by its hash, a show by the files of the service that lists them. */
	const castable = (row: SearchResult, provider: CachedProvider): (() => Promise<void>) | null => {
		if (!target.imdbId || target.kind === 'anime' || !availableOn(row, provider)) return null;
		const release = { imdbId: target.imdbId, hash: row.hash };
		if (target.kind === 'movie') return () => cast({ service: provider, release: { ...release, kind: 'movie' } });
		const files = episodesToCast(provider === 'rd' ? row.rdFiles : provider === 'tb' ? row.tbFiles : row.files, target.season);
		if (!files.length && (provider === 'rd' || provider === 'tb' || provider === 'ad')) return null;
		return () => cast({ service: provider, release: { ...release, kind: 'tv', files, season: target.season, episode: typeof part === 'number' ? part : 1 } });
	};
	/** Its own stop for a run, or null while this page has one, or another page one on the same service. */
	const beginRun = (provider: ProviderId): AbortController | null => {
		if (stopRun.current || addRuns.busy(provider)) return Alert.alert('One at a time', stopRun.current ? 'This page is still adding or checking releases. Stop that, or let it finish first.' : RUN_BUSY), null;
		return (stopRun.current = new AbortController());
	};
	const startSeason = async (plan: SeasonPlan) => {
		const label = PROVIDER_META[plan.provider].label;
		const own = beginRun(plan.provider);
		if (!own) return;
		setRun(`Adding to ${label}…`);
		const adding = { signal: own.signal, still: loginScope(plan.provider) };
		let tried = 0;
		try {
			const done = await addRuns.only(plan.provider, () => runSeasonPlan(plan, (hash) => {
				setRun(`Adding release ${++tried} to ${label}…${plan.provider === 'rd' ? ' It takes about one a minute.' : ''}`);
				return addCached(plan.provider, hash, true, adding);
			}, () => undefined, own.signal));
			Alert.alert(done.added ? `${done.added} added to ${label}` : `Nothing added to ${label}`, done.refused ? `${label} stopped taking adds. Try again in a while.` : done.missing.length ? 'It is not complete: some releases were not cached after all, or hold too few episodes.' : target.title);
		} catch (error) {
			Alert.alert(`Could not add to ${label}`, error instanceof Error ? error.message : String(error));
		} finally {
			stopRun.current = null;
			setRun(null);
		}
	};
	/** Asks a service about every listed release it is not known to have, by adding and removing each. */
	const checkListed = async (provider: 'rd' | 'ad' | 'dl') => {
		const { label } = PROVIDER_META[provider];
		const limit = Number(webPrefs.get('availabilityCheckLimit'));
		const rows = shown.filter((row) => !availableOn(row, provider) && !copyOn(row, provider) && !(provider === 'rd' && isRdBlockedFilename(row.title))).slice(0, limit > 0 ? limit : undefined);
		const own = beginRun(provider);
		if (!own) return;
		const checking = { signal: own.signal, still: loginScope(provider) };
		let found = 0, asked = 0;
		const checkAll = async () => {
			for (const row of rows) {
				if (own.signal.aborted) break;
				setRun(`Checking ${label}: ${asked} of ${rows.length}, ${found} cached${provider === 'rd' ? '. It takes about one a minute.' : ''}`);
				const outcome = await waitOut(() => addCached(provider, row.hash, false, checking), own.signal);
				if (outcome === 'paused') {
					if (own.signal.aborted) break;
					throw new Error(`${label} stopped taking adds. Try again in a while.`);
				}
				asked++;
				if (outcome === 'added') found++;
				search.mark(row.hash, provider, outcome === 'added');
			}
		};
		try {
			await addRuns.only(provider, checkAll);
			Alert.alert(`${label}: ${found} of ${asked} cached`, asked < rows.length ? 'The rest were not checked.' : target.title);
		} catch (error) {
			Alert.alert(`Could not check ${label}`, error instanceof Error ? error.message : String(error));
		} finally {
			stopRun.current = null;
			setRun(null);
		}
	};
	/** A check's other half where Settings asks for tracker stats: who shares what the service does not hold. */
	const countSeeders = async (row: SearchResult): Promise<string> => {
		if (!webPrefs.on('includeTrackerStats') || PROVIDERS.some((provider) => provider !== 'rd' && provider !== 'ad' && provider !== 'dl' && availableOn(row, provider))) return '';
		const found = await seeders(row.hash).catch(() => null);
		if (!found) return '';
		search.note(new Map([[row.hash.toLowerCase(), { trackerStats: toStats(found) }]]));
		return `${found.seeders} seeding, ${found.leechers} downloading`;
	};
	/** Adds the best film a service has ready, and only if it is: nothing is left downloading (DMM web's Instant RD). */
	const addBest = (row: SearchResult, provider: ProviderId) => void working(row, 'Adding…', `Could not add it to ${PROVIDER_META[provider].label}`, async () => {
		if (!(await clearedToAdd(provider, await providerToken(provider), row.hash))) return;
		const outcome = await addCached(provider, row.hash);
		const { label } = PROVIDER_META[provider];
		if (outcome === 'paused') throw new Error(`${label} is not taking adds right now. Try again in a few minutes.`);
		search.mark(row.hash, provider, outcome === 'added');
		Alert.alert(outcome === 'added' ? `Added to ${label}` : `Not cached on ${label} after all`, outcome === 'added' ? row.title : 'Nothing was kept. Quick actions offers the next one now.');
	});
	const quick = () => {
		const actions: SheetAction[] = [];
		// A dub nobody asked for is not picked on the person's behalf.
		const listed = shown.filter((row) => !row.noVideos && !isCyrillicLed(row.title));
		const best = listed.find((row) => playsOn(row, connected));
		if (best && (target.kind === 'movie' || typeof part === 'number')) {
			const provider = playsOn(best, connected)!;
			actions.push({ label: `Play the best from ${PROVIDER_META[provider].label}`, onPress: () => void play(best, provider) });
		}
		if (target.kind === 'movie') {
			for (const provider of providers.filter(hasCache)) {
				const add = bestToAdd(listed, provider, (row) => Boolean(copyOn(row, provider)));
				if (add) actions.push({ label: `Add the best to ${PROVIDER_META[provider].label}`, onPress: () => addBest(add, provider) });
				const first = listed.find((row) => castable(row, provider));
				if (first) actions.push({ label: `Cast the best from ${castName(provider)}`, onPress: () => void working(first, 'Casting…', 'Could not cast', castable(first, provider)!) });
			}
		}
		if (target.kind === 'season') {
			const aired = airedEpisodeCount(target.season, target.episodeCounts[target.season] ?? 0, facts.last_episode_to_air);
			const inLibrary = (provider: ProviderId) => new Set(snapshot.items.filter((item) => item.provider === provider).map((item) => item.hash.toLowerCase()));
			for (const provider of providers.filter(hasCache)) {
				for (const whole of [true, false]) {
					const plan = listedSeason(shown, provider, whole, target.season, aired, inLibrary(provider));
					if (plan) actions.push({ label: `${whole ? 'Add the whole season' : `Add ${plan.summary.episodeAddCount} single episodes`} to ${PROVIDER_META[provider].label}`, onPress: () => void startSeason(plan) });
				}
			}
		}
		for (const provider of (['rd', 'ad', 'dl'] as const).filter((each) => connected[each] && shown.some((row) => !availableOn(row, each)))) actions.push({ label: `Check all listed on ${PROVIDER_META[provider].label}`, onPress: () => void checkListed(provider) });
		const detail = actions.length ? `${shown.length} listed releases` : 'Nothing listed is cached on your services.';
		const stremio = stremioPage(target, part);
		if (stremio) actions.push({ label: 'Open in Stremio', onPress: () => openStremio(stremio) });
		setSheet({ title: 'Quick actions', detail, actions });
	};
	const open = useRef<(row: SearchResult) => void>(() => undefined);
	open.current = (row) => {
		const player = providers.find((provider) => copyOn(row, provider)?.status === 'finished') ?? playsOn(row, connected);
		const notes = cacheNotes(row, providers, Date.now());
		const actions: SheetAction[] = [];
		if (player) actions.push({ label: `${copyOn(row, player) ? 'Play' : 'Add and play'} from ${PROVIDER_META[player].label}`, onPress: () => void play(row, player) });
		if (player && videosOf(row).length > 1) actions.push({ label: `Files (${videosOf(row).length})`, onPress: () => chooseFile(row, player) });
		const moved = connected.rd ? movedCopy(row) : null;
		if (moved) {
			const there = copyOn(moved, 'rd');
			if (there?.status === 'finished') actions.push({ label: 'Play the Real-Debrid copy', onPress: () => void play(moved, 'rd', undefined, row) });
			else if (!there) actions.push({ label: 'Add the Real-Debrid copy · cached', onPress: () => void working(row, 'Adding…', 'Could not add it to Real-Debrid', async () => void (await add(moved, 'rd'))) });
		}
		for (const provider of providers) {
			const { label } = PROVIDER_META[provider];
			const copy = copyOn(row, provider);
			// Filed under another hash, it is another row of the library: not for this one to take out.
			if (copy && copy.hash.toLowerCase() !== row.hash.toLowerCase()) actions.push({ label: `In ${label} under another hash`, onPress: () => Alert.alert(`In ${label}`, `It is in your library as “${copy.title}”. Remove it there.`) });
			else if (copy) {
				actions.push({
					label: `Remove from ${label}`,
					destructive: true,
					onPress: () => Alert.alert(`Remove from ${label}?`, row.title, [{ text: 'Cancel', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => void working(row, 'Removing…', `Could not remove it from ${label}`, () => remove(provider, copy.id)) }]),
				});
			} else actions.push({ label: `Add to ${label}${availableOn(row, provider) ? (archiveOn(row, provider) ? ' · cached archive' : ' · cached') : ''}`, onPress: () => void working(row, 'Adding…', `Could not add it to ${label}`, async () => void (await add(row, provider))) });
		}
		for (const provider of providers.filter(hasCache)) {
			const send = castable(row, provider);
			if (send) actions.push({ label: `Cast to Stremio from ${PROVIDER_META[provider].label}`, onPress: () => void working(row, 'Casting…', 'Could not cast', send) });
		}
		// These three answer from DMM's tables, which can be behind; the others are asked directly.
		for (const provider of (['rd', 'ad', 'dl'] as const).filter((each) => connected[each] && !copyOn(row, each))) {
			const { label } = PROVIDER_META[provider];
			actions.push({ label: `Check ${label}`, onPress: () => void working(row, `Checking ${label}…`, `Could not check ${label}`, async () => {
				const outcome = await addCached(provider, row.hash, false);
				if (outcome === 'paused') throw new Error(`${label} is not taking adds right now. Try again in a few minutes.`);
				search.mark(row.hash, provider, outcome === 'added');
				const shared = outcome === 'added' ? '' : await countSeeders(row);
				Alert.alert(outcome === 'added' ? `Cached on ${label}` : `Not cached on ${label}`, [shared, row.title].filter(Boolean).join('\n'));
			}) });
		}
		if (!PROVIDERS.some((provider) => availableOn(row, provider))) actions.push({ label: 'Count seeders', onPress: () => void working(row, 'Asking the trackers…', 'Could not count seeders', async () => {
			const found = await seeders(row.hash);
			search.note(new Map([[row.hash.toLowerCase(), { trackerStats: toStats(found) }]]));
			Alert.alert(`${found.seeders} seeding, ${found.leechers} downloading`, row.title);
		}) });
		if (target.imdbId && connected.rd && !copyOn(row, 'rd') && !row.rdAvailable) {
			const input = { hash: row.hash, imdbId: target.imdbId, title: row.title, sizeBytes: row.fileSize ? Math.round(row.fileSize * 1024 * 1024) : undefined };
			const returnPath = target.kind === 'season' ? `/show/${target.imdbId}/${target.season}` : target.kind === 'movie' ? `/movie/${target.imdbId}` : undefined;
			if (connected.tb && row.tbAvailable && !row.tbTransferred) {
				actions.push({ label: SEND_LABEL, onPress: () => void working(row, 'Sending…', 'Could not send it to Real-Debrid', async () => {
					const outcome = await send({ ...input, returnPath });
					Alert.alert(outcome === 'done' ? 'In your Real-Debrid library' : 'Transfer started', outcome === 'done' ? row.title : 'Follow it under Browse, Transfers.');
				}) });
			}
			actions.push({ label: 'Request from others', onPress: () => Alert.alert('Request this release?', 'Someone with TorBox can send it to you. DMM saves your Real-Debrid login so it can deliver the release later.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Request', onPress: () => void working(row, 'Requesting…', 'Could not request it', async () => {
				const filed = await ask({ ...input, mediaType: target.kind === 'movie' ? 'movie' : 'show', returnPath });
				Alert.alert(filed.delivered ? 'In your Real-Debrid library' : 'Requested', row.title);
			}) }]) });
		}
		actions.push({ label: 'Release info', onPress: () => setInfo({ row, notes }) });
		if (!Platform.isTV) actions.push({ label: 'Share magnet', onPress: () => void Share.share({ message: magnetForHash(row.hash, row.title) }).catch(() => undefined) });
		if (providers.length) actions.push({ label: 'Report', onPress: () => report(row) });
		setSheet({ title: row.title, detail: [sizeLine(row, target, facts.episodeCount), notes].filter(Boolean).join('\n'), actions });
	};
	const openRow = useCallback((row: SearchResult) => open.current(row), []);

	const choose = (label: string, options: { value: string; label: string }[], current: string, set: (value: string) => void) =>
		setSheet({ title: label, actions: [{ label: 'Any', checked: !current, onPress: () => set('') }, ...options.map((option) => ({ label: option.label, checked: option.value === current, onPress: () => set(option.value) }))] });
	const languageChip = (kind: TrackKind, label: string) => {
		const offered = () => languageOptions(coverageOf(rowsFor(withLanguage(query, kind, '')), kind === 'audio' ? audio : subs));
		const current = chosenLanguage(query, kind, offered());
		return (
			<DropdownChip key={kind} label={current ? `${label}: ${current}` : label} active={Boolean(current)} onPress={() => {
				setLanguagesAsked(true);
				const options = offered();
				if (!options.length) return Alert.alert(label, 'No languages are known for these releases yet. DMM is being asked; try again in a moment.');
				choose(label, options.map((option) => ({ value: option.tag, label: option.label })), current, (tag) => setQuery(withLanguage(query, kind, tag)));
			}} />
		);
	};

	if (unavailable) {
		const path = target.kind === 'anime' ? `/anime/${target.slug.replace(/^anidb-/, '')}` : target.kind === 'season' ? `/show/${target.imdbId}/${target.season}` : `/movie/${target.imdbId}`;
		return (
			<View>
				<EmptyState title="Releases are on DMM web" detail={Platform.isTV ? `This DMM server does not offer its search to apps. Open ${DMM_ORIGIN.replace(/^https?:\/\//, '')}${path} on your phone.` : 'This DMM server does not offer its search to apps yet.'} />
				{Platform.isTV ? null : (
					<Pressable accessibilityRole="link" accessibilityLabel="Open on DMM" onPress={() => void browserState().then((saved) => dmmPageUrl(path, saved)).then((url) => Linking.openURL(url)).catch((error: unknown) => Alert.alert('Could not open DMM', String(error)))} style={[styles.primaryButton, { backgroundColor: theme.accent, alignSelf: 'center' }]}>
						<Text style={[styles.primaryButtonText, { color: theme.onAccent }]}>Open on DMM</Text>
					</Pressable>
				)}
			</View>
		);
	}

	const waiting = Object.entries(state.sources).filter(([, source]) => source.status === 'loading').map(([name]) => formatSourceLabel(name));
	const failed = Object.entries(state.sources).filter(([, source]) => source.status === 'error').map(([name]) => formatSourceLabel(name));
	const hidden = state.rows.length - allowed.length;
	const status = [
		`${shown.length} of ${state.rows.length} releases`,
		hidden ? `${hidden} hidden, Real-Debrid refuses their names` : '',
		waiting.length ? `asking ${waiting.join(', ')}` : state.settled ? '' : 'checking what is cached',
		failed.length ? `no answer from ${failed.join(', ')}` : '',
		state.status === 'processing' ? 'DMM is looking for more right now' : '',
	].filter(Boolean).join(' · ');
	const header = (
		<View style={{ gap: 10, paddingVertical: 10 }}>
			{chips.length ? (
				<ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: PADDING }}>
					{chips.map((chip) => (
						<View key={String(chip.part)} style={{ opacity: chip.empty && chip.part !== part ? 0.45 : 1 }}>
							<FilterButton label={chip.count ? `${chip.label} ${chip.count}` : chip.label} accessibilityLabel={`${chip.label}${chip.count === undefined ? '' : `, ${chip.count} releases`}${chip.unaired ? ', not aired yet' : ''}`} active={chip.part === part} onPress={() => pick(chip.part)} />
						</View>
					))}
				</ScrollView>
			) : null}
			<View style={{ paddingHorizontal: PADDING }}><SearchField accessibilityLabel="Filter releases" placeholder="Filter: 1080p, hevc, -cam" value={query} onChangeText={(text) => setQuery(text.toLowerCase())} /></View>
			<ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: PADDING }}>
				{(shown.length && providers.length) || stremioPage(target, part) ? <FilterButton label="Quick actions" active={false} onPress={quick} /> : null}
				{bestMatch ? <FilterButton label="Best match" active={bestFirst} onPress={() => setBestFirst(!bestFirst)} /> : null}
				{[...providers.filter(hasCache).map((provider) => [`is:${provider}`, `${SHORT[provider]} cached`]), ...(providers.length > 1 ? [['is:cached', 'Any cached']] : [])].map(([token, label]) => <FilterButton key={token} label={label} active={hasAvailabilityToken(query, token)} onPress={() => setQuery(toggleAvailabilityToken(query, token))} />)}
				{RESOLUTIONS.map((resolution) => <FilterButton key={resolution} label={resolution} active={hasResolutionToken(query, resolution)} onPress={() => setQuery(toggleResolutionToken(query, resolution))} />)}
				{SELECTS.map(([kind, label]) => {
					const current = chosenRelease(query, kind);
					return <DropdownChip key={kind} label={current ? `${label}: ${current}` : label} active={Boolean(current)} onPress={() => choose(label, countedReleaseOptions(kind, rowsFor(withRelease(query, kind, '')), torrentBytes).map((option) => ({ value: option.value, label: `${option.label} (${option.count})` })), current, (value) => setQuery(withRelease(query, kind, value)))} />;
				})}
				{languageChip('audio', 'Audio')}
				{languageChip('subs', 'Subtitles')}
				{hasTrackToken(query, 'audio') || hasTrackToken(query, 'subs') ? <FilterButton label="Include unknown" active={unsure} onPress={() => setUnsure(!unsure)} /> : null}
				{byVideos.map((chip) => <FilterButton key={chip.label} label={`${chip.label} ${chip.count}`} accessibilityLabel={`${chip.label}, ${chip.count} releases`} active={hasVideos(query, chip.query)} onPress={() => setQuery(toggleVideos(query, chip.query))} />)}
				{byWord.map((chip) => <FilterButton key={chip.label} label={chip.label} active={hasTerm(query, chip.query)} onPress={() => setQuery(toggleTerm(query, chip.query))} />)}
				{webPrefs.on('showMassReportButtons') && query.trim() && shown.length ? <FilterButton label="Report listed" active={false} onPress={reportShown} /> : null}
			</ScrollView>
			<View style={[styles.row, { gap: 8, paddingHorizontal: PADDING }]}>
				{state.settled ? null : <ActivityIndicator size="small" color={theme.accent} />}
				<Text accessibilityLiveRegion="polite" style={{ flex: 1, color: theme.muted, fontSize: 12.5 }}>{status}</Text>
			</View>
			{run ? (
				<View style={[styles.row, { gap: 10, paddingHorizontal: PADDING }]}>
					<Text accessibilityLiveRegion="polite" style={{ flex: 1, color: theme.accent, fontSize: 13.5 }}>{run}</Text>
					<FilterButton label="Stop" active={false} onPress={() => { stopRun.current?.abort(); setRun('Stopping after this one…'); }} />
				</View>
			) : null}
			{state.error ? <ErrorBanner message={state.error} actionLabel="Search again" onAction={() => void search.start(null)} busy={!state.settled} /> : null}
		</View>
	);
	return (
		<>
			<FlatList
				data={shown}
				keyExtractor={(row) => row.hash}
				keyboardShouldPersistTaps="handled"
				ListHeaderComponent={header}
				initialNumToRender={12}
				windowSize={9}
				contentContainerStyle={{ paddingBottom: 24 }}
				renderItem={({ item }) => <ReleaseRow row={item} line={[sizeLine(item, target, facts.episodeCount), seedLine(item), connected.rd && item.tbTransferred && !item.rdAvailable ? 'on Real-Debrid under another name' : ''].filter(Boolean).join(' · ')} audio={webPrefs.on('showAudioFlags') ? audio.get(item.hash.toLowerCase()) : undefined} subs={webPrefs.on('showSubtitleFlags') ? subs.get(item.hash.toLowerCase()) : undefined} providers={providers} held={held.get(item.hash.toLowerCase())} busy={busy[item.hash]} onOpen={openRow} />}
				ListEmptyComponent={state.settled && !state.error ? <EmptyState title={state.rows.length ? 'No release matches' : 'No releases yet'} detail={state.rows.length ? 'Clear the filter, or pick another episode.' : target.kind === 'anime' ? 'DMM has found none of this anime so far.' : 'DMM has been asked to look for this title. Come back in a while.'} /> : undefined}
				ListFooterComponent={state.settled && state.hasMore ? (
					<Pressable accessibilityRole="button" accessibilityLabel="Show more releases" onPress={() => void search.more(part)} style={[styles.outlineButton, { borderColor: theme.accent, margin: PADDING }]}><Text style={[styles.outlineButtonText, { color: theme.accent }]}>Show more</Text></Pressable>
				) : undefined}
			/>
			{sheet ? <ActionSheet {...sheet} onClose={() => setSheet(null)} /> : null}
			{info ? <ReleaseInfo row={info.row} size={sizeLine(info.row, target, facts.episodeCount)} notes={info.notes} identity={searchLogins.identities()[0]} onClose={() => setInfo(null)} /> : null}
		</>
	);
}

const languagesOf = (coverage: SubtitleCoverage | undefined): string => {
	if (!coverage) return '';
	const names = Object.keys(coverage.counts).filter((code) => code.length === 3).map((code) => code.toUpperCase());
	return names.length > 4 ? `${names.slice(0, 3).join(' ')} +${names.length - 3}` : names.join(' ');
};

const ReleaseRow = memo(function ReleaseRow({ row, line, audio, subs, providers, held, busy, onOpen }: { row: SearchResult; line: string; audio?: SubtitleCoverage; subs?: SubtitleCoverage; providers: readonly ProviderId[]; held?: LibraryItem[]; busy?: string; onOpen: (row: SearchResult) => void }) {
	const theme = useAppTheme();
	const cached = providers.filter((provider) => availableOn(row, provider));
	const mine = providers.filter((provider) => held?.some((item) => item.provider === provider));
	const spoken = [audio && languagesOf(audio), subs && languagesOf(subs) && `subs ${languagesOf(subs)}`].filter(Boolean).join(' · ');
	const label = [row.title, line, cached.length ? `cached on ${cached.map((provider) => `${PROVIDER_META[provider].label}${archiveOn(row, provider) ? ' as an archive' : ''}`).join(', ')}` : 'not known to be cached', mine.length ? `in your library on ${mine.map((provider) => PROVIDER_META[provider].label).join(', ')}` : '', row.program ? `contains a program: ${row.program.name}` : '', busy].filter(Boolean).join(', ');
	return (
		<Pressable accessibilityRole="button" accessibilityLabel={label} disabled={Boolean(busy)} onPress={() => onOpen(row)} style={({ pressed, focused }) => ({ gap: 4, paddingHorizontal: PADDING, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: theme.border, backgroundColor: pressed || focused ? theme.surface : 'transparent' })}>
			<Text numberOfLines={3} style={{ color: theme.text, fontSize: 14, lineHeight: 19 }}>{row.title}</Text>
			<View style={[styles.row, { flexWrap: 'wrap', gap: 6 }]}>
				{providers.filter((provider) => cached.includes(provider) || mine.includes(provider)).map((provider) => (
					<View key={provider} style={{ flexDirection: 'row', alignItems: 'center', gap: 2, backgroundColor: PROVIDER_META[provider].color, borderRadius: 4, paddingHorizontal: 4 }}>
						{mine.includes(provider) ? <Icon name="check" size={11} color={provider === 'tb' || provider === 'pm' ? '#fff' : '#111827'} /> : null}
						<Text style={{ fontSize: 10.5, fontWeight: '800', color: provider === 'tb' || provider === 'pm' ? '#fff' : '#111827' }}>{SHORT[provider]}{archiveOn(row, provider) ? ' archive' : ''}</Text>
					</View>
				))}
				{row.program ? <Text numberOfLines={1} style={{ color: theme.danger, fontSize: 12.5 }}>Contains a program: {row.program.name}</Text> : null}
				<Text style={{ color: busy ? theme.accent : theme.muted, fontSize: 12.5 }}>{[busy ?? line, spoken].filter(Boolean).join(' · ')}</Text>
			</View>
		</Pressable>
	);
});
