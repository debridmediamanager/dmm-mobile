import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, RefreshControl, Switch, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useApp } from '../AppContext';
import { confirmNativeAction } from '../confirmAction';
import { DmmError, errorText } from '../dmmCall';
import type { RootStackParamList } from '../navigation';
import { boardFacts, boardLabel, canFulfil, canWithdraw, failureOf, fetchBoard, fetchLeaders, fetchMine, fetchSends, fileRequest, fulfil, linkSends, mineLabel, thank, towardReward, withdraw, type FulfillerStats, type Leader, type PublicRequest, type RdLogin } from '../requests';
import { readValue } from '../sync';
import { useAppTheme } from '../theme';
import { pageOf } from '../transfers';
import { EmptyState, ErrorBanner, IconButton, Screen, styles, TextField } from '../ui';
import { timeAgo } from '../web/utils/timeAgo';
import { ActionRow, edges, PADDING, SmallButton, Tag, useKeys } from './dmmParts';
import { useRead } from './ExploreScreen';
import { TvHeading } from './ListsScreen';

/** Asks for a release with this device's Real-Debrid login, which DMM keeps to deliver it later. */
export function useAsk() {
	const { browserState } = useApp();
	const { read, sponsorToken } = useKeys();
	return useCallback(async (input: Parameters<typeof fileRequest>[0]) => {
		const { rd, send } = await read();
		if (!rd) throw new Error('Connect Real-Debrid in Accounts first.');
		const state = await browserState();
		const [clientId, clientSecret, refreshToken] = ['rd:clientId', 'rd:clientSecret', 'rd:refreshToken'].map((key) => readValue(state[key]));
		const login: RdLogin = clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : { apiKey: rd };
		return fileRequest(input, rd, login, await sponsorToken(), send);
	}, [browserState, read, sponsorToken]);
}

/** DMM web's /requests: your own asks, your sends, and the board anybody with TorBox can send from. */
export function RequestsScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Requests'>) {
	const theme = useAppTheme();
	const { read, hasRd, hasTb } = useKeys();
	const ask = useAsk();
	const [onlyServable, setOnlyServable] = useState(true);
	const [rows, setRows] = useState<PublicRequest[] | null>(null);
	const [mine, setMine] = useState<PublicRequest[]>([]);
	const [hasMore, setHasMore] = useState(false);
	const [error, setError] = useState('');
	const [loading, setLoading] = useState(false);
	const [busy, setBusy] = useState<Record<string, boolean>>({});
	const [reads, setReads] = useState(0);
	const offset = useRef(0);
	const run = useRef(0);

	const load = useCallback(async (reset: boolean) => {
		const own = ++run.current;
		setLoading(true);
		try {
			const keys = await read();
			const from = reset ? 0 : offset.current;
			const page = await fetchBoard(keys, from, onlyServable, keys.send);
			if (own !== run.current) return;
			offset.current = from + page.requests.length;
			setHasMore(page.hasMore);
			setError('');
			setRows((current) => {
				if (reset || !current) return page.requests;
				const seen = new Set(current.map((row) => row.id));
				return [...current, ...page.requests.filter((row) => !seen.has(row.id))];
			});
			if (reset) setMine(keys.rd ? await fetchMine(keys.rd, keys.send).catch(() => []) : []);
		} catch (caught) {
			if (own === run.current) setError(errorText(caught));
		} finally {
			if (own === run.current) setLoading(false);
		}
	}, [onlyServable, read]);
	useEffect(() => void load(true), [load]);

	const act = async (row: PublicRequest, failed: string, work: () => Promise<void>) => {
		if (busy[row.id]) return;
		setBusy((current) => ({ ...current, [row.id]: true }));
		try {
			await work();
		} catch (caught) {
			Alert.alert(failed, errorText(caught));
			// Nothing changed on DMM: it only stops being offered. Anything else may mean somebody took it.
			if (caught instanceof DmmError && caught.data?.uncached === true) patch(row.id, { tbCached: false });
			else void load(true);
		} finally {
			setBusy((current) => ({ ...current, [row.id]: false }));
		}
	};
	const patch = (id: string, change: Partial<PublicRequest>) => setRows((current) => current?.map((row) => (row.id === id ? { ...row, ...change } : row)) ?? null);
	const patchMine = (id: string, change: Partial<PublicRequest>) => setMine((current) => current.map((row) => (row.id === id ? { ...row, ...change } : row)));
	const rdKey = async () => {
		const { rd } = await read();
		if (!rd) throw new Error('Connect Real-Debrid in Accounts first.');
		return rd;
	};

	const send = (row: PublicRequest) =>
		confirmNativeAction('Send this with your TorBox?', `${row.title || row.hash}\n\nIt uses your TorBox quota and lands in the asker's Real-Debrid, not yours. It usually takes about half an hour, shows in your TorBox meanwhile and is removed afterwards.`, () => void act(row, 'Could not send it', async () => {
			const { rd, tb } = await read();
			if (!tb) throw new Error('Connect TorBox in Accounts first.');
			const { jobId, delivered } = await fulfil(row.id, { rd, tb });
			if (delivered) {
				setRows((current) => current?.filter((other) => other.id !== row.id) ?? null);
				Alert.alert('Delivered', 'Real-Debrid already had this, so it went straight to the asker. Your TorBox was not used.');
			} else patch(row.id, { status: 'claimed', jobId, sendingByMe: true });
			setReads((count) => count + 1);
		}), 'Send');
	const take = (row: PublicRequest) =>
		confirmNativeAction('Withdraw this request?', row.title || row.hash, () => void act(row, 'Could not withdraw it', async () => {
			await withdraw(row.id, await rdKey());
			setRows((current) => current?.filter((other) => other.id !== row.id) ?? null);
			patchMine(row.id, { status: 'cancelled' });
		}), 'Withdraw');
	const thanks = (row: PublicRequest) => void act(row, 'Could not send thanks', async () => {
		await thank(row.id, await rdKey());
		patchMine(row.id, { thanked: true, canThank: false });
	});
	const again = (row: PublicRequest) => void act(row, 'Could not ask again', async () => {
		const filed = await ask({ hash: row.hash, imdbId: row.imdbId, title: row.title, mediaType: row.mediaType === 'show' ? 'show' : 'movie' });
		if (filed.delivered) patchMine(row.id, { status: 'fulfilled' });
		else setMine((current) => current.map((other) => (other.id === row.id ? filed.request : other)));
	});

	const line = (row: PublicRequest, own: boolean) => {
		const name = row.title || row.hash;
		const status = own ? mineLabel(row) : boardLabel(row);
		const failure = failureOf(row, own);
		return (
			<ActionRow
				key={row.id}
				title={name}
				label={`${name}, ${status}`}
				onPress={() => navigation.navigate('Title', { imdbId: row.imdbId, kind: row.mediaType === 'show' ? 'tv' : 'movie' })}
				actions={
					<View style={[styles.row, { gap: 6 }]}>
						{own && row.status === 'claimed' ? <SmallButton label="Follow" accessibilityLabel={`Follow ${name} on Transfers`} onPress={() => navigation.navigate('Transfers')} /> : null}
						{own && row.status === 'expired' ? <SmallButton label="Ask again" accessibilityLabel={`Ask again for ${name}`} disabled={busy[row.id]} onPress={() => again(row)} /> : null}
						{own && row.canThank ? <SmallButton icon="heart-outline" label="Thank" accessibilityLabel={`Thank whoever sent ${name}`} disabled={busy[row.id]} onPress={() => thanks(row)} /> : null}
						{!own && canFulfil(row, hasTb) ? <SmallButton icon="send-outline" label="Send" accessibilityLabel={`Send ${name} with your TorBox`} disabled={busy[row.id]} onPress={() => send(row)} /> : null}
						{canWithdraw(row, own) ? <IconButton icon="delete-outline" label={`Withdraw ${name}`} color={theme.danger} disabled={busy[row.id]} onPress={() => take(row)} /> : null}
					</View>
				}
			>
				<View style={[styles.row, { flexWrap: 'wrap', gap: 6 }]}>
					<Tag label={status} color={['open', 'claimed', 'fulfilled'].includes(row.status) ? theme.accent : undefined} />
					<Text style={{ color: theme.muted, fontSize: 12 }}>{[...(own ? (row.thanked ? ['Thanked'] : []) : boardFacts(row, hasTb && onlyServable)), timeAgo(row.createdAt)].join(' · ')}</Text>
				</View>
				{failure ? <Text numberOfLines={2} style={{ color: theme.muted, fontSize: 12.5 }}>{failure}</Text> : null}
			</ActionRow>
		);
	};
	const heading = (text: string) => <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: '700', paddingHorizontal: PADDING, paddingTop: 14, paddingBottom: 6 }}>{text}</Text>;

	return (
		<Screen edges={edges}>
			<TvHeading title="Requests" />
			<FlatList
				data={rows ?? []}
				keyExtractor={(row) => row.id}
				renderItem={({ item }) => line(item, false)}
				refreshControl={<RefreshControl refreshing={loading && rows !== null} tintColor={theme.accent} onRefresh={() => { setReads((count) => count + 1); void load(true); }} />}
				onEndReachedThreshold={0.6}
				onEndReached={() => hasMore && !loading && !error && void load(false)}
				contentContainerStyle={{ paddingBottom: 24 }}
				ListHeaderComponent={
					<>
						{error ? <ErrorBanner message={`Could not load the board: ${error}`} actionLabel="Retry" onAction={() => void load(true)} busy={loading} /> : null}
						{hasRd && mine.length ? <>{heading('Your requests')}{mine.map((row) => line(row, true))}</> : null}
						{hasTb ? <Sends reads={reads} /> : null}
						{hasTb ? <Leaders /> : null}
						{heading('Open requests')}
						{hasTb ? (
							<View style={[styles.rowBetween, { paddingHorizontal: PADDING, paddingBottom: 6 }]}>
								<Text style={{ color: theme.text, fontSize: 14, flex: 1 }}>Only releases TorBox has cached</Text>
								<Switch accessibilityLabel="Only releases TorBox has cached" value={onlyServable} onValueChange={(next) => { setRows(null); setOnlyServable(next); }} trackColor={{ true: theme.accent, false: theme.border }} thumbColor={theme.surface} />
							</View>
						) : <Text style={{ color: theme.muted, fontSize: 12.5, paddingHorizontal: PADDING, paddingBottom: 6 }}>With TorBox connected you can send these.</Text>}
					</>
				}
				ListEmptyComponent={rows ? <EmptyState title={hasTb && onlyServable ? 'Nothing here is on TorBox right now' : 'Nothing requested right now'} /> : error ? undefined : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />}
			/>
		</Screen>
	);
}

/** Your sends, how each went, and what they earn. Names no price and links to no sponsorship page. */
function Sends({ reads }: { reads: number }) {
	const theme = useAppTheme();
	const { sponsor } = useApp();
	const { read } = useKeys();
	const [stats, setStats] = useState<FulfillerStats | null>(null);
	const [editing, setEditing] = useState(false);
	const [typed, setTyped] = useState(sponsor?.apiKey ?? '');
	const [showName, setShowName] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	useEffect(() => {
		let current = true;
		void read().then(fetchSends).then((next) => current && (setStats(next), setShowName(next.showName)), () => undefined);
		return () => void (current = false);
	}, [read, reads]);
	if (!stats) return null;
	const link = async () => {
		setBusy(true);
		setError('');
		try {
			const next = await linkSends(await read(), typed.trim(), showName);
			setStats(next);
			setEditing(false);
			if (next.earnedUntil && sponsor && !sponsor.active) await sponsor.link(typed);
		} catch (caught) {
			setError(errorText(caught));
		} finally {
			setBusy(false);
		}
	};
	const toward = towardReward(stats);
	const muted = { color: theme.muted, fontSize: 12.5 } as const;
	return (
		<View style={[styles.accountCard, { marginHorizontal: PADDING, padding: 12, gap: 6, backgroundColor: theme.surface, borderColor: theme.border }]}>
			<Text style={{ color: theme.text, fontSize: 15, fontWeight: '700' }}>Your sends</Text>
			<Text style={{ color: theme.text, fontSize: 13 }}>{[`${stats.sends} sent`, stats.sending ? `${stats.sending} sending` : '', `${stats.thanked} thanked`, stats.earnedUntil ? `sponsor perks until ${new Date(stats.earnedUntil).toLocaleDateString()}` : ''].filter(Boolean).join(' · ')}</Text>
			<View style={[styles.progressTrack, { marginTop: 0, backgroundColor: theme.border }]}><View style={[styles.progressFill, { width: `${Math.round((toward / stats.sendsPerBlock) * 100) || 0}%`, backgroundColor: theme.accent }]} /></View>
			<Text style={muted}>{toward} of {stats.sendsPerBlock} toward {stats.daysPerBlock} days of DMM sponsor perks, such as Torznab and Newznab. One send per asker per day counts; zurg and rex access are not included.</Text>
			{stats.recent.map((send) => (
				<View key={`${send.hash}-${send.startedAt}`}>
					<Text numberOfLines={1} style={{ color: theme.text, fontSize: 12.5 }}>{send.status === 'sending' ? 'Sending' : send.status === 'delivered' ? 'Sent' : "Didn't make it"} · {timeAgo(send.endedAt ?? send.startedAt)} · {send.title || send.hash}</Text>
					{send.reason ? <Text style={muted}>{send.reason}</Text> : null}
				</View>
			))}
			{editing ? (
				<>
					<TextField accessibilityLabel="DMM API key" value={typed} onChangeText={setTyped} placeholder="Paste your DMM API key" autoCapitalize="none" autoCorrect={false} secureTextEntry style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.input }]} />
					<View style={styles.rowBetween}>
						<Text style={{ color: theme.text, fontSize: 13.5, flex: 1 }}>Show my name on the leaderboard</Text>
						<Switch accessibilityLabel="Show my name on the leaderboard" value={showName} onValueChange={setShowName} trackColor={{ true: theme.accent, false: theme.border }} thumbColor={theme.surface} />
					</View>
					<View style={styles.row}>
						<SmallButton label={busy ? 'Linking…' : 'Link'} disabled={busy || !typed.trim()} onPress={() => void link()} />
						<SmallButton label="Cancel" color={theme.muted} onPress={() => setEditing(false)} />
					</View>
				</>
			) : (
				<View style={[styles.row, { flexWrap: 'wrap' }]}>
					{stats.linked ? <Text style={[muted, { flex: 1 }]}>Linked{stats.showName ? ', shown by name' : ''}</Text> : null}
					<SmallButton label={stats.linked ? 'Change' : 'Link your DMM API key to collect'} onPress={() => setEditing(true)} />
				</View>
			)}
			{error ? <Text style={[styles.inlineError, { color: theme.danger }]}>{error}</Text> : null}
		</View>
	);
}

function Leaders() {
	const theme = useAppTheme();
	const { data } = useRead('request-leaders', () => fetchLeaders());
	if (!data || (!data.week.length && !data.allTime.length)) return null;
	const board = (title: string, rows: Leader[]) => (
		<View style={{ flex: 1, minWidth: 0 }}>
			<Text style={{ color: theme.muted, fontSize: 12.5 }}>{title}</Text>
			{rows.length ? rows.slice(0, 3).map((row, index) => (
				<View key={index} style={styles.rowBetween}>
					<Text numberOfLines={1} style={{ color: row.name ? theme.text : theme.muted, fontSize: 12.5, flex: 1 }}>{index + 1}. {row.name ?? 'Anonymous'}</Text>
					<Text style={{ color: theme.text, fontSize: 12.5, fontWeight: '700' }}>{row.sends}</Text>
				</View>
			)) : <Text style={{ color: theme.muted, fontSize: 12.5 }}>Nobody yet</Text>}
		</View>
	);
	return (
		<View style={[styles.accountCard, { marginHorizontal: PADDING, padding: 12, gap: 6, backgroundColor: theme.surface, borderColor: theme.border }]}>
			<Text style={{ color: theme.text, fontSize: 15, fontWeight: '700' }}>Most sent</Text>
			<View style={{ flexDirection: 'row', gap: 20 }}>{board('This week', data.week)}{board('All time', data.allTime)}</View>
		</View>
	);
}

/**
 * DMM web's Request button for one release Real-Debrid does not have. A request is for a release, not a title, so it
 * needs the hash. Nothing shows without Real-Debrid, or once the release is in it.
 */
export function RequestButton({ hash, imdbId, kind, season, title, sizeBytes }: { hash: string; imdbId: string; kind: 'movie' | 'tv'; season?: number; title: string; sizeBytes?: number }) {
	const { snapshot } = useApp();
	const { hasRd } = useKeys();
	const ask = useAsk();
	const [state, setState] = useState<'idle' | 'asking' | 'asked' | 'delivered'>('idle');
	if (!hasRd || snapshot.items.some((item) => item.provider === 'rd' && item.hash.toLowerCase() === hash.toLowerCase())) return null;
	const request = async () => {
		setState('asking');
		try {
			const filed = await ask({ hash, imdbId, title, mediaType: kind === 'tv' ? 'show' : 'movie', sizeBytes: sizeBytes && Math.round(sizeBytes), returnPath: pageOf(kind, imdbId, season) });
			setState(filed.delivered ? 'delivered' : 'asked');
		} catch (caught) {
			setState('idle');
			Alert.alert('Could not request it', errorText(caught));
		}
	};
	return <SmallButton icon="hand-heart-outline" label={{ idle: 'Request', asking: 'Requesting…', asked: 'Requested', delivered: 'In your library' }[state]} accessibilityLabel={`Request ${title}`} disabled={state !== 'idle'} onPress={() => void request()} />;
}
