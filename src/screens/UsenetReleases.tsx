import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Platform, Text, View } from 'react-native';
import { File, Paths } from 'expo-file-system';
import { useApp } from '../AppContext';
import { formatBytes } from '../core';
import { errorText } from '../dmmCall';
import { pickFolder, saveText } from '../saveFiles';
import { appTokenHeaders } from '../searchToken';
import { readValue } from '../sync';
import { useAppTheme } from '../theme';
import { ActionSheet, EmptyState, ErrorBanner, FilterButton, Pressable, SearchField, styles, type SheetAction } from '../ui';
import { cleanNzb, searchUsenet, sendUsenetToRd, usenetTransfers, type UsenetResult } from '../usenet';
import { filterReleases } from '../web/utils/usenetMerge';
import { timeAgo } from '../web/utils/timeAgo';
import { PADDING, useKeys } from './dmmParts';
import { useRead } from './ExploreScreen';

const SENT = { started: 'Transfer started', joined: 'Joined a running transfer', held: 'In your Real-Debrid library' } as const;

/** DMM web's Usenet tab. DMM's indexers list the postings; Real-Debrid gets one through DMM, TorBox from this device. */
export function UsenetReleases({ target, onTransfers }: { target: { imdbId: string; season?: number; title: string }; onTransfers: () => void }) {
	const theme = useAppTheme();
	const { addFile, browserState } = useApp();
	const { read, sponsorToken, hasRd, hasTb } = useKeys();
	const [query, setQuery] = useState('');
	const [packs, setPacks] = useState(false);
	const [busy, setBusy] = useState<Record<string, string>>({});
	const [sent, setSent] = useState<Record<string, string>>({});
	const [sheet, setSheet] = useState<{ title: string; detail: string; actions: SheetAction[] } | null>(null);
	const { data, error, loading, reload } = useRead(`usenet:${target.imdbId}:${target.season ?? ''}`, () => searchUsenet(target, appTokenHeaders));
	const [known, setKnown] = useState<Awaited<ReturnType<typeof usenetTransfers>>>(new Map());
	useEffect(() => {
		if (!data?.length) return;
		let current = true;
		void read().then(({ rd }) => usenetTransfers(data.map((row) => row.id), rd)).then((rows) => current && setKnown(rows));
		return () => {
			current = false;
		};
	}, [data, read]);
	const hasPacks = Boolean(data?.some((row) => row.isPack));
	const rows = useMemo(() => filterReleases(query, (data ?? []).filter((row) => !packs || row.isPack)), [data, packs, query]);

	const working = async (row: UsenetResult, label: string, work: () => Promise<string>) => {
		setBusy((all) => ({ ...all, [row.id]: label }));
		try {
			const outcome = await work();
			setSent((all) => ({ ...all, [row.id]: outcome }));
		} catch (caught) {
			Alert.alert('Usenet', errorText(caught));
		} finally {
			setBusy(({ [row.id]: _done, ...rest }) => rest);
		}
	};
	const toRd = async (row: UsenetResult) => {
		const { rd } = await read();
		if (!rd) throw new Error('Connect Real-Debrid in Accounts first.');
		const state = await browserState();
		const [clientId, clientSecret, refreshToken] = ['rd:clientId', 'rd:clientSecret', 'rd:refreshToken'].map((key) => readValue(state[key]));
		// The queue runs for hours; Real-Debrid's own login outlives the key sent with it.
		const oauth = clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
		const returnPath = target.season === undefined ? `/movie/${target.imdbId}` : `/show/${target.imdbId}/${target.season}`;
		return SENT[await sendUsenetToRd({ id: row.id, title: row.title, imdbId: target.imdbId, rdKey: rd, oauth, returnPath }, await sponsorToken())];
	};
	const toTorBox = async (row: UsenetResult) => {
		const nzb = await cleanNzb(row, appTokenHeaders);
		const file = new File(Paths.cache, nzb.name);
		file.create({ overwrite: true });
		try {
			file.write(nzb.text);
			await addFile('tb', { uri: file.uri, name: nzb.name });
		} finally {
			file.delete();
		}
		return 'Sent to TorBox';
	};
	const save = async (row: UsenetResult) => {
		const folder = await pickFolder();
		if (!folder) return '';
		const nzb = await cleanNzb(row, appTokenHeaders);
		await saveText(folder, nzb.name, nzb.text);
		return 'NZB saved';
	};
	const stateOf = (row: UsenetResult): string => {
		if (busy[row.id] || sent[row.id]) return busy[row.id] || sent[row.id];
		const transfer = known.get(row.id);
		if (!transfer) return '';
		if (transfer.status === 'completed') return 'Already fetched: sending adds it at once';
		if (transfer.status === 'failed') return `Failed before${transfer.error ? `: ${transfer.error}` : ''}`;
		return transfer.yours ? 'On its way to you' : 'Being fetched: sending joins it';
	};
	const open = (row: UsenetResult) => {
		const actions: SheetAction[] = [];
		if (hasRd) actions.push({ label: 'Send to Real-Debrid', onPress: () => void working(row, 'Sending…', () => toRd(row)) });
		if (hasTb) actions.push({ label: 'Send to TorBox (Pro plan)', onPress: () => void working(row, 'Sending…', () => toTorBox(row)) });
		if (!Platform.isTV) actions.push({ label: 'Save the NZB', onPress: () => void working(row, 'Cleaning the NZB…', () => save(row)) });
		if (hasRd) actions.push({ label: 'Open Transfers', onPress: onTransfers });
		setSheet({ title: row.title, detail: formatBytes(row.size), actions });
	};

	return (
		<>
			<FlatList
				data={rows}
				keyExtractor={(row) => row.id}
				keyboardShouldPersistTaps="handled"
				contentContainerStyle={{ paddingBottom: 24 }}
				ListHeaderComponent={
					<View style={{ gap: 10, padding: PADDING }}>
						<SearchField accessibilityLabel="Filter postings" placeholder="Filter: 1080p, hevc, -cam" value={query} onChangeText={setQuery} />
						{hasPacks ? <View style={styles.row}><FilterButton label="Season packs" active={packs} onPress={() => setPacks(!packs)} /></View> : null}
						{data ? <Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 12.5 }}>{rows.length} of {data.length} Usenet postings</Text> : null}
						{error ? <ErrorBanner message={error} actionLabel="Retry" onAction={reload} busy={loading} /> : null}
					</View>
				}
				ListEmptyComponent={data ? <EmptyState title={data.length ? 'No posting matches' : 'Nothing on Usenet'} detail={data.length ? 'Clear the filter.' : 'DMM’s indexers list no posting of this title.'} /> : error ? undefined : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />}
				renderItem={({ item }) => {
					const state = stateOf(item);
					const facts = [formatBytes(item.size), item.isPack ? 'Season pack' : '', item.pubDate ? timeAgo(item.pubDate) : ''].filter(Boolean).join(' · ');
					return (
						<Pressable accessibilityRole="button" accessibilityLabel={[item.title, facts, state].filter(Boolean).join(', ')} disabled={Boolean(busy[item.id])} onPress={() => open(item)} style={({ pressed, focused }) => ({ gap: 4, paddingHorizontal: PADDING, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: theme.border, backgroundColor: pressed || focused ? theme.surface : 'transparent' })}>
							<Text numberOfLines={3} style={{ color: theme.text, fontSize: 14, lineHeight: 19 }}>{item.title}</Text>
							<Text style={{ color: theme.muted, fontSize: 12.5 }}>{facts}</Text>
							{state ? <Text numberOfLines={2} style={{ color: theme.accent, fontSize: 12.5 }}>{state}</Text> : null}
						</Pressable>
					);
				}}
			/>
			{sheet ? <ActionSheet {...sheet} onClose={() => setSheet(null)} /> : null}
		</>
	);
}
