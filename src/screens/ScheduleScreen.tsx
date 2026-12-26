import { useMemo, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, RefreshControl, SectionList, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as IntentLauncher from 'expo-intent-launcher';
import { File, Paths } from 'expo-file-system';
import { useApp } from '../AppContext';
import { byDay, dayLabel, dayStart, timeLabel } from '../calendar';
import type { RootStackParamList } from '../navigation';
import { fetchSchedule, fetchWantedShows, googleCalendarUrl, icsOf, isoDate, scheduleFilter, type ScheduledEpisode } from '../schedule';
import { useAppTheme } from '../theme';
import { episodeCode } from '../titles';
import { EmptyState, ErrorBanner, FilterButton, IconButton, Pressable, Screen, SearchField, styles } from '../ui';
import { webPrefs } from '../webPrefs';
import { useRead } from './ExploreScreen';
import { useLibraryTitles } from './hooks';
import { TvHeading } from './ListsScreen';
import { QrSheet } from './QrSheet';
import { Poster } from './TitlesView';

const PADDING = 12;
const edges: Array<'top' | 'bottom'> = Platform.isTV ? ['top', 'bottom'] : ['bottom'];
const idle = () => () => undefined;
const FLAG_GRANT_READ_URI_PERMISSION = 1;

/** Hands an .ics to the calendar app: Android passes it as content:// with leave to read it. */
async function openIcs(episodes: readonly ScheduledEpisode[], name: string): Promise<void> {
	const file = new File(Paths.cache, `${name}.ics`);
	file.create({ overwrite: true });
	await file.write(icsOf(episodes, Date.now()));
	// Android's module has contentUri; its types leave it out.
	const data = (file as unknown as { contentUri: string }).contentUri;
	await IntentLauncher.startActivityAsync('android.intent.action.VIEW', { data, type: 'text/calendar', flags: FLAG_GRANT_READ_URI_PERMISSION }).catch(() => {
		throw new Error('No app here opens calendar files.');
	});
}

const failed = (error: unknown) => Alert.alert('Could not add it', error instanceof Error ? error.message : String(error));

/** DMM web's /calendar: every show's episodes, the last 7 days and the next 7; a row opens the show. */
export function ScheduleScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Schedule'>) {
	const theme = useAppTheme();
	const { sponsor } = useApp();
	const library = useLibraryTitles();
	useSyncExternalStore(webPrefs.subscribe, webPrefs.getVersion);
	const isSponsor = useSyncExternalStore(sponsor ? sponsor.subscribe : idle, () => Boolean(sponsor?.active));
	const now = Date.now();
	const today = dayStart(now);
	const { data, error, loading, reload } = useRead(isoDate(now), () => fetchSchedule(Date.now()));
	const [view, setView] = useState<'upcoming' | 'aired'>('upcoming');
	const [query, setQuery] = useState('');
	const [wanted, setWanted] = useState<Set<string> | null>(null);
	const [wantedState, setWantedState] = useState({ reading: false, error: '' });
	const [qr, setQr] = useState<{ title: string; url: string } | null>(null);
	const google = webPrefs.on('showCalendarAddButtonsGoogle');
	// A TV has no calendar app to hand a file to.
	const ics = webPrefs.on('showCalendarAddButtonsApple') && !Platform.isTV;

	const shown = useMemo(() => {
		const matches = scheduleFilter(query);
		return (data ?? []).filter((ep) => (view === 'upcoming' ? ep.airsAt >= today : ep.airsAt < today) && (!wanted || wanted.has(ep.imdbId)) && matches(ep));
	}, [data, query, today, view, wanted]);
	const sections = useMemo(() => {
		const days = byDay(shown) as { day: number; episodes: ScheduledEpisode[] }[];
		return (view === 'aired' ? days.reverse() : days).map(({ day, episodes }) => ({ title: dayLabel(day, now), data: episodes }));
	}, [shown, view, today]);
	const filtered = Boolean(query.trim() || wanted);

	const toggleWanted = async () => {
		if (wanted) return setWanted(null);
		if (wantedState.reading || !sponsor) return;
		setWantedState({ reading: true, error: '' });
		try {
			const token = await sponsor.token();
			if (!token) throw new Error('Your DMM API key is no longer active.');
			setWanted(await fetchWantedShows(token));
			setWantedState({ reading: false, error: '' });
		} catch (caught) {
			setWantedState({ reading: false, error: caught instanceof Error ? caught.message : String(caught) });
		}
	};
	const addToGoogle = (ep: ScheduledEpisode) => {
		const url = googleCalendarUrl(ep);
		if (Platform.isTV) return setQr({ title: `${ep.show} ${episodeCode(ep.season, ep.episode)}`, url });
		void Linking.openURL(url).catch(failed);
	};

	return (
		<Screen edges={edges}>
			<TvHeading title="All shows" />
			<View style={{ paddingHorizontal: PADDING, paddingTop: 8, paddingBottom: 4, gap: 8 }}>
				<SearchField accessibilityLabel="Search the schedule" value={query} onChangeText={setQuery} placeholder="Show, network, S01E01 or IMDb id" />
				<View style={[styles.row, { gap: 8, flexWrap: 'wrap' }]}>
					<FilterButton label="Upcoming" active={view === 'upcoming'} onPress={() => setView('upcoming')} />
					<FilterButton label="Last 7 days" active={view === 'aired'} onPress={() => setView('aired')} />
					{isSponsor ? <FilterButton label={wantedState.reading ? 'Reading…' : 'Wanted'} accessibilityLabel="Only my wanted shows" active={Boolean(wanted)} onPress={() => void toggleWanted()} /> : null}
					{filtered && shown.length && !Platform.isTV ? <FilterButton label="Export .ics" accessibilityLabel={`Export ${shown.length} episodes to a calendar file`} active={false} onPress={() => void openIcs(shown, `dmm-calendar-${isoDate(now)}`).catch(failed)} /> : null}
				</View>
			</View>
			{error ? <ErrorBanner message={error} actionLabel="Retry" onAction={reload} busy={loading} /> : null}
			{wantedState.error ? <ErrorBanner message={wantedState.error} actionLabel="Retry" onAction={() => void toggleWanted()} /> : null}
			{!data ? (
				error ? null : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />
			) : (
				<SectionList
					sections={sections}
					keyExtractor={(ep) => `${ep.imdbId}:${ep.season}:${ep.episode}`}
					stickySectionHeadersEnabled={false}
					keyboardShouldPersistTaps="handled"
					refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} tintColor={theme.accent} />}
					contentContainerStyle={{ paddingBottom: 24, flexGrow: 1 }}
					ListEmptyComponent={<EmptyState title={query.trim() ? 'No episodes match' : wanted ? 'None of your wanted shows airs in these days' : 'No episodes in these days'} />}
					renderSectionHeader={({ section }) => (
						<Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: '700', paddingHorizontal: PADDING, paddingTop: 14, paddingBottom: 6 }}>
							{section.title}
							<Text style={{ color: theme.muted, fontSize: 12.5, fontWeight: '400' }}>{`  ${section.data.length}`}</Text>
						</Text>
					)}
					renderItem={({ item: ep }) => {
						const code = episodeCode(ep.season, ep.episode);
						const time = timeLabel(ep);
						const held = library.has(ep.imdbId);
						return (
							<View style={[styles.row, { borderBottomWidth: 1, borderBottomColor: theme.border, paddingRight: google || ics ? 6 : 0 }]}>
								<Pressable
									accessibilityRole="button"
									accessibilityLabel={[ep.show, code, ep.premiere ? 'premiere' : '', ep.network, time, held ? 'in your library' : ''].filter(Boolean).join(', ')}
									onPress={() => navigation.navigate('Title', { imdbId: ep.imdbId, kind: 'tv', title: ep.show })}
									style={({ pressed, focused }) => [styles.row, { flex: 1, gap: 10, paddingHorizontal: PADDING, paddingVertical: 6, backgroundColor: pressed || focused ? theme.surface : 'transparent' }]}
								>
									<Poster imdbId={ep.imdbId} title={ep.show} width={44} />
									<View style={{ flex: 1 }}>
										<Text numberOfLines={1} style={{ color: theme.text, fontSize: 15, fontWeight: '600' }}>{ep.show}</Text>
										<Text numberOfLines={1} style={{ color: theme.muted, fontSize: 13 }}>{[code, ep.network].filter(Boolean).join(' · ')}</Text>
										{ep.premiere || held ? <Text numberOfLines={1} style={{ color: theme.accent, fontSize: 12.5 }}>{[ep.premiere ? 'Premiere' : '', held ? 'In your library' : ''].filter(Boolean).join(' · ')}</Text> : null}
									</View>
									{time ? <Text style={{ color: theme.muted, fontSize: 12.5 }}>{time}</Text> : null}
								</Pressable>
								{google ? <IconButton icon="google" label={`Add ${ep.show} ${code} to Google Calendar`} color={theme.accent} onPress={() => addToGoogle(ep)} /> : null}
								{ics ? <IconButton icon="calendar-plus" label={`Add ${ep.show} ${code} to the calendar app`} color={theme.accent} onPress={() => void openIcs([ep], `${ep.imdbId}-${code}`).catch(failed)} /> : null}
							</View>
						);
					}}
				/>
			)}
			{qr ? <QrSheet {...qr} detail="Scan to add it to Google Calendar with your phone." onClose={() => setQr(null)} /> : null}
		</Screen>
	);
}
