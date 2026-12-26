import { useState, useSyncExternalStore } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, Switch, Text, View } from 'react-native';
import { useApp } from '../AppContext';
import { chosenRelease, RELEASE_OPTIONS, withRelease, type ReleaseTermKind } from '../web/utils/releaseTokens';
import { hasResolutionToken, RESOLUTIONS, toggleResolutionToken } from '../web/utils/resolutionTokens';
import { useAppTheme } from '../theme';
import { ActionSheet, DropdownChip, Pressable, Screen, styles, TextField, useLayout, type SheetAction } from '../ui';
import { webPrefs, type PrefName } from '../webPrefs';
import { useCastSettingsSync } from './castParts';
import { TvHeading } from './ListsScreen';

export type Choice = readonly [value: string, label: string];
export const MOVIE_SIZES: Choice[] = [['1', '1 GB'], ['3', '3 GB'], ['5', '5 GB'], ['15', '15 GB'], ['30', '30 GB'], ['60', '60 GB'], ['0', 'Biggest available']];
export const EPISODE_SIZES: Choice[] = [['0.1', '100 MB'], ['0.3', '300 MB'], ['0.5', '500 MB'], ['1', '1 GB'], ['3', '3 GB'], ['5', '5 GB'], ['0', 'Biggest available']];
const YEARS: Choice[] = [['off', 'Off'], ['0', 'Exact year'], ['1', '±1 year'], ['2', '±2 years']];
const TABS: Choice[] = [['torrents', 'Torrents'], ['usenet', 'Usenet']];
const KINDS: [ReleaseTermKind, string][] = [['size', 'Size'], ['quality', 'Quality'], ['codec', 'Codec'], ['hdr', 'HDR']];
const SOURCES: [name: string, on: PrefName, tor: PrefName][] = [['Torrentio', 'enableTorrentio', 'enableTorrentioTor'], ['Peerflix', 'enablePeerflix', 'enablePeerflixTor'], ['MediaFusion', 'enableMediaFusion', 'enableMediaFusionTor']];
/** DMM's ceilings (its src/utils/sponsorLimits.ts). */
export const otherStreams = (sponsor: boolean): Choice[] => Array.from({ length: (sponsor ? 10 : 5) + 1 }, (_, value) => [String(value), value === 0 ? 'None' : `${value}`]);

const failed = (caught: unknown) => Alert.alert('Could not save the setting', caught instanceof Error ? caught.message : String(caught));
const save = (name: PrefName, value: string) => void webPrefs.set(name, value).catch(failed);

/** The rest of DMM web's Settings, shared with it, and the DMM API key of a sponsorship. */
export function PrefsScreen() {
	const theme = useAppTheme();
	const { wide } = useLayout();
	const { sponsor } = useApp();
	useSyncExternalStore(webPrefs.subscribe, webPrefs.getVersion);
	useCastSettingsSync();
	const [sheet, setSheet] = useState<{ title: string; actions: SheetAction[] } | null>(null);

	const heading = (text: string) => <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: '700', marginTop: 14 }}>{text}</Text>;
	const line = (title: string, control: React.ReactNode, detail?: string) => (
		<View key={title} style={{ paddingVertical: 6 }}>
			<View style={[styles.rowBetween, { minHeight: 40, gap: 12 }]}>
				<Text style={{ color: theme.text, fontSize: 15, flex: 1 }}>{title}</Text>
				{control}
			</View>
			{detail ? <Text style={{ color: theme.muted, fontSize: 12.5 }}>{detail}</Text> : null}
		</View>
	);
	const toggle = (name: PrefName, label: string) => <Switch accessibilityLabel={label} value={webPrefs.on(name)} onValueChange={(next) => save(name, String(next))} trackColor={{ true: theme.accent, false: theme.border }} thumbColor={Platform.OS === 'android' ? theme.surface : undefined} />;
	const flag = (name: PrefName, title: string, detail?: string) => line(title, toggle(name, title), detail);
	const pick = (name: PrefName, title: string, choices: Choice[], detail?: string) => {
		const value = webPrefs.get(name);
		const label = choices.find(([id]) => id === value)?.[1] ?? value;
		return line(title, <DropdownChip label={label} active={false} onPress={() => setSheet({ title, actions: choices.map(([id, text]) => ({ label: text, checked: id === value, onPress: () => save(name, id) })) })} />, detail);
	};
	const best = webPrefs.get('bestMatch');
	const resolution = RESOLUTIONS.find((entry) => hasResolutionToken(best, entry)) ?? '';

	return (
		<Screen edges={Platform.isTV ? ['top', 'bottom'] : ['bottom']}>
			<TvHeading title="Search and results" />
			<KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
				<ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, wide && styles.contentWide]}>
					<Text style={{ color: theme.muted, fontSize: 13 }}>Shared with DMM web: a change on either side shows on both.</Text>
					{sponsor ? <SponsorKey /> : null}

					{heading('Results')}
					<Typed name="defaultTorrentsFilter" title="Default torrents filter" placeholder="Words or a regex, such as 1080p" />
					<Text style={{ color: theme.text, fontSize: 15, marginTop: 6 }}>Best match</Text>
					<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
						<DropdownChip label={resolution || 'Resolution'} active={Boolean(resolution)} onPress={() => setSheet({ title: 'Preferred resolution', actions: [{ label: 'Any', checked: !resolution, onPress: () => resolution && save('bestMatch', toggleResolutionToken(best, resolution)) }, ...RESOLUTIONS.map((entry) => ({ label: entry, checked: entry === resolution, onPress: () => entry !== resolution && save('bestMatch', toggleResolutionToken(best, entry)) }))] })} />
						{KINDS.map(([kind, title]) => {
							const chosen = chosenRelease(best, kind);
							const label = RELEASE_OPTIONS[kind].find((option) => option.value === chosen)?.label ?? chosen;
							return <DropdownChip key={kind} label={label || title} active={Boolean(chosen)} onPress={() => setSheet({ title: `Preferred ${title === 'HDR' ? title : title.toLowerCase()}`, actions: [{ label: 'Any', checked: !chosen, onPress: () => save('bestMatch', withRelease(best, kind, '')) }, ...RELEASE_OPTIONS[kind].map((option) => ({ label: option.label, checked: option.value === chosen, onPress: () => save('bestMatch', withRelease(best, kind, option.value)) }))] })} />;
						})}
					</View>
					<Typed name="bestMatch" title="" label="Best match terms" placeholder="res:1080p quality:bluray size:7-15" clean={(text) => text.toLocaleLowerCase()} detail="Lists what fits more of these first and hides nothing. Cached results still come first." />
					{pick('defaultResultsTab', 'Open results on', TABS)}
					{pick('movieYearFilter', 'Prefilter movies by year', YEARS)}
					{flag('showSeasonFilter', 'Prefilter shows by season')}
					{flag('onlyTrustedTorrents', 'Only trusted torrents')}
					{flag('hideAnime', 'Hide anime in search and on Home')}
					{flag('hideRdBlockedTorrents', 'Hide torrents Real-Debrid blocks')}
					{flag('tbCacheOnly', 'Add only cached torrents to TorBox')}
					{flag('showAudioFlags', 'Show audio languages')}
					{flag('showSubtitleFlags', 'Show subtitle languages')}
					{flag('remuxMovieSubtitles', 'Look up movie subtitles by remux')}

					{heading('Service check')}
					<Typed name="availabilityCheckLimit" title="Most torrents to check at once" placeholder="0 for no limit" numeric clean={(text) => text.replace(/\D/g, '') || '0'} />
					{flag('includeTrackerStats', 'Include tracker stats', 'Adds seeders and leechers; slower.')}

					{heading('Outside sources')}
					<Text style={{ color: theme.muted, fontSize: 12.5 }}>More cached torrents for Real-Debrid. “Tor” goes through DMM's proxy, past their rate limits.</Text>
					{SOURCES.map(([name, on, tor]) => line(name, <View style={[styles.row, { gap: 8 }]}>{toggle(on, name)}<Text style={{ color: theme.muted, fontSize: 13 }}>Tor</Text>{toggle(tor, `${name} through Tor`)}</View>))}

					{heading('Playing and casting')}
					{pick('movieMaxSize', 'Biggest movie', MOVIE_SIZES)}
					{pick('episodeMaxSize', 'Biggest episode', EPISODE_SIZES)}
					{pick('otherStreamsLimit', 'Other streams in DMM Cast', otherStreams(sponsor?.active ?? false), sponsor?.active ? undefined : 'Sponsors can show up to 10.')}
					{flag('hideCastOption', 'Hide “Cast a file inside a torrent”')}

					{heading('More')}
					{flag('downloadMagnets', 'Save magnets as files', 'Instead of copying them, on DMM web.')}
					{flag('showCalendarAddButtonsGoogle', 'Google Calendar button in the calendar')}
					{flag('showCalendarAddButtonsApple', '.ics button in the calendar')}
					{flag('showMassReportButtons', 'Show mass report buttons')}
				</ScrollView>
			</KeyboardAvoidingView>
			{sheet ? <ActionSheet title={sheet.title} actions={sheet.actions} onClose={() => setSheet(null)} /> : null}
		</Screen>
	);
}

/** A typed setting, saved when the field is left rather than on every letter. */
function Typed({ name, title, label = title, placeholder, detail, numeric, clean = (text) => text }: { name: PrefName; title: string; label?: string; placeholder: string; detail?: string; numeric?: boolean; clean?: (text: string) => string }) {
	const theme = useAppTheme();
	const saved = webPrefs.get(name);
	const [draft, setDraft] = useState<string | null>(null);
	const done = () => {
		if (draft === null) return;
		const next = clean(draft.trim());
		if (next !== saved) save(name, next);
		setDraft(null);
	};
	return (
		<View style={{ paddingVertical: 6, gap: 6 }}>
			{title ? <Text style={{ color: theme.text, fontSize: 15 }}>{title}</Text> : null}
			<TextField accessibilityLabel={label} value={draft ?? saved} onChangeText={setDraft} onBlur={done} onSubmitEditing={done} placeholder={placeholder} autoCapitalize="none" autoCorrect={false} keyboardType={numeric ? 'number-pad' : 'default'} returnKeyType="done" style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.input }]} />
			{detail ? <Text style={{ color: theme.muted, fontSize: 12.5 }}>{detail}</Text> : null}
		</View>
	);
}

/** Links the DMM API key. It names no price and links to no payment page (Play's payments policy). */
export function SponsorKey() {
	const theme = useAppTheme();
	const { sponsor } = useApp();
	const account = sponsor!;
	useSyncExternalStore(account.subscribe, account.getVersion);
	const [typed, setTyped] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const link = async () => {
		setBusy(true);
		setError('');
		try {
			await account.link(typed);
			setTyped('');
		} catch (caught) {
			setError(caught instanceof Error ? caught.message : String(caught));
		} finally {
			setBusy(false);
		}
	};
	const linked = Boolean(account.apiKey);
	return (
		<View style={[styles.accountCard, { backgroundColor: theme.surface, borderColor: theme.border, marginTop: 12 }]}>
			<View style={styles.rowBetween}>
				<Text style={[styles.accountTitle, { color: theme.text, flex: 1 }]}>DMM API key</Text>
				{linked ? <Pressable accessibilityRole="button" accessibilityLabel="Disconnect DMM API key" onPress={() => void account.disconnect()} style={[styles.outlineButton, { borderColor: theme.danger }]}><Text style={[styles.outlineButtonText, { color: theme.danger }]}>Disconnect</Text></Pressable> : null}
			</View>
			<Text style={[styles.subheading, { color: theme.muted, marginTop: 0 }]}>{linked ? (account.active ? 'Linked. Wanted, Books and the higher limits are open here and on your other devices.' : 'Linked, but DMM says this sponsorship is not active right now.') : 'For sponsors: opens Wanted, Books and higher limits, here and on your other devices.'}</Text>
			{linked ? null : (
				<>
					<TextField accessibilityLabel="DMM API key" value={typed} onChangeText={setTyped} onSubmitEditing={() => void link()} placeholder="Paste your key" autoCapitalize="none" autoCorrect={false} secureTextEntry style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.input }]} />
					<Pressable accessibilityRole="button" accessibilityLabel="Link DMM API key" disabled={busy || !typed.trim()} onPress={() => void link()} style={[styles.primaryButton, { backgroundColor: theme.accent, opacity: busy || !typed.trim() ? 0.55 : 1 }]}><Text style={[styles.primaryButtonText, { color: theme.onAccent }]}>{busy ? 'Checking…' : 'Link'}</Text></Pressable>
				</>
			)}
			{error ? <Text style={[styles.inlineError, { color: theme.danger }]}>{error}</Text> : null}
		</View>
	);
}
