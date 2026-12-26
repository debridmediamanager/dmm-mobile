import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, FlatList, Platform, RefreshControl, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { useApp } from '../AppContext';
import { confirmNativeAction } from '../confirmAction';
import { errorText } from '../dmmCall';
import type { LibraryItem } from '../model';
import type { RootStackParamList } from '../navigation';
import { documentStore } from '../playback';
import { readValue } from '../sync';
import { appTokenHeaders } from '../searchToken';
import { useAppTheme } from '../theme';
import { releaseSeason } from '../titles';
import { canRemove, canRetry, deleteTransfer, fetchTransfers, pageOf, POLL_MS, TransferTracker, uploadNzb, type TransferRow } from '../transfers';
import { EmptyState, ErrorBanner, FilterButton, IconButton, Screen, styles } from '../ui';
import { filenameParse } from '../web/utils/filenameParse';
import { transferContextFromPath } from '../web/utils/transferContext';
import { describeTransfer } from '../web/utils/transferPhase';
import { ORIGIN_LABELS, originOf } from '../web/utils/transfers';
import { ActionRow, edges, PADDING, Sheet, SmallButton, Tag, TitlePicker, useKeys, type TitlePick } from './dmmParts';
import { TvHeading } from './ListsScreen';

const tracker = new TransferTracker(documentStore('transfers-v1.json'));
/** Loaded on use, as in Library: a TV has no document picker. */
const pickerModule = () => import('expo-document-picker');
const nameOf = (release: string): string => {
	const name = release.replace(/\.nzb$/i, '');
	return filenameParse(name).title || name;
};

/** Sends a release TorBox has to Real-Debrid, or joins the transfer of it already running. */
export function useSend() {
	const { add, loginScope, providerAccount } = useApp();
	const { read, sponsorToken } = useKeys();
	const addToRd = useCallback((hash: string, account: string) => add('rd', hash, account), [add]);
	const send = useCallback(async (input: Parameters<TransferTracker['send']>[0]) => {
		const still = loginScope('rd', 'tb');
		const [rd, { tb }] = await Promise.all([providerAccount('rd'), read()]);
		if (!rd || !tb) throw new Error('Connect Real-Debrid and TorBox in Accounts first.');
		return tracker.send(input, { rd: rd.token, account: rd.id, tb, sponsor: await sponsorToken(), still }, addToRd);
	}, [addToRd, loginScope, providerAccount, read, sponsorToken]);
	return { send, addToRd };
}

type Page = { cursor: string | null; start: number };
const FIRST: Page = { cursor: null, start: 0 };

/** DMM web's /transfers: every job on the Real-Debrid account, whichever device started it. */
export function TransfersScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Transfers'>) {
	const theme = useAppTheme();
	const { snapshot, loginScope, providerAccount } = useApp();
	const { read, hasRd, hasTb } = useKeys();
	const { send, addToRd } = useSend();
	const [rows, setRows] = useState<TransferRow[] | null>(null);
	const [degraded, setDegraded] = useState(false);
	const [error, setError] = useState('');
	const [pulling, setPulling] = useState(false);
	const [pages, setPages] = useState<Page[]>([FIRST]);
	const [next, setNext] = useState<string | null>(null);
	const [busy, setBusy] = useState<Record<string, boolean>>({});
	const [nzb, setNzb] = useState<{ name: string; nzbText: string } | null>(null);
	const page = pages[pages.length - 1];
	const shown = useRef(page.cursor);
	shown.current = page.cursor;

	const refresh = useCallback(async () => {
		const { cursor } = page;
		const still = loginScope('rd');
		// An answer for the page that was left would show its rows under the new one's range, one for another account somebody else's.
		const wanted = () => shown.current === cursor && still();
		try {
			const { rd } = await read();
			if (!wanted()) return;
			if (!rd) return setRows([]);
			const answer = await fetchTransfers(rd, cursor);
			if (!wanted()) return;
			setRows(answer.transfers);
			setDegraded(answer.degraded.length > 0);
			setNext(answer.next);
			setError('');
		} catch (caught) {
			if (wanted()) setError(errorText(caught));
		}
	}, [loginScope, page, read]);

	useFocusEffect(useCallback(() => {
		if (!hasRd) return;
		void refresh();
		const timer = setInterval(() => AppState.currentState === 'active' && void refresh(), POLL_MS);
		return () => clearInterval(timer);
	}, [hasRd, refresh]));
	useEffect(() => {
		if (hasRd) void providerAccount('rd').then((rd) => rd && tracker.deliverOwed(rd.id, addToRd)).catch(() => undefined);
		// The name stands for the account: another one signed in has its own to be given.
	}, [addToRd, hasRd, providerAccount, snapshot.labels.rd]);

	const turn = (stack: Page[]) => {
		setRows(null);
		setNext(null);
		setError('');
		setPages(stack);
	};
	const act = async (row: TransferRow, failed: string, work: () => Promise<unknown>) => {
		setBusy((current) => ({ ...current, [row.id]: true }));
		try {
			await work();
		} catch (caught) {
			Alert.alert(failed, errorText(caught));
		} finally {
			setBusy((current) => ({ ...current, [row.id]: false }));
			void refresh();
		}
	};
	const retry = (row: TransferRow) => void act(row, 'Could not send it again', () => send({ hash: row.hash!, imdbId: row.imdbId!, title: row.title || row.name || undefined, returnPath: row.returnPath }));
	const remove = (row: TransferRow, over: boolean) =>
		confirmNativeAction(over ? 'Clear this transfer?' : 'Cancel this transfer?', over ? 'You will be able to send the release again.' : 'The job will be stopped and deleted.', () => void act(row, over ? 'Could not clear it' : 'Could not cancel it', async () => {
			const { rd } = await read();
			if (!rd) throw new Error('Connect Real-Debrid in Accounts first.');
			await deleteTransfer(row, rd);
			setRows((current) => current?.filter((other) => other.id !== row.id) ?? null);
		}), over ? 'Clear' : 'Stop it');
	const pickNzb = async () => {
		try {
			const picked = await (await pickerModule()).getDocumentAsync({ type: ['application/x-nzb', 'application/octet-stream', '*/*'], copyToCacheDirectory: true });
			if (!picked.canceled) setNzb({ name: picked.assets[0].name, nzbText: await (await fetch(picked.assets[0].uri)).text() });
		} catch (caught) {
			Alert.alert('Could not read that file', errorText(caught));
		}
	};

	const row = ({ item }: { item: TransferRow }) => {
		const progress = describeTransfer(item.source, item);
		const place = transferContextFromPath(item.returnPath);
		const name = item.title || item.name || item.id;
		const { imdbId } = item;
		const tint = progress.phase === 'failed' ? theme.danger : progress.phase === 'completed' ? undefined : theme.accent;
		return (
			<ActionRow
				title={name}
				label={`${name}, ${progress.label}${progress.percent !== null && !progress.terminal ? `, ${progress.percent}%` : ''}`}
				onPress={place && imdbId ? () => navigation.navigate('Title', { imdbId, kind: place.mediaType, title: item.title }) : undefined}
				actions={
					<View style={[styles.row, { gap: 6 }]}>
						{canRetry(item, rows ?? [], hasTb) ? <IconButton icon="restart" label={`Retry ${name}`} color={theme.accent} disabled={busy[item.id]} onPress={() => retry(item)} /> : null}
						{canRemove(item) ? <IconButton icon={progress.terminal ? 'delete-outline' : 'close'} label={`${progress.terminal ? 'Clear' : 'Cancel'} ${name}`} color={theme.danger} disabled={busy[item.id]} onPress={() => remove(item, progress.terminal)} /> : null}
					</View>
				}
			>
				<View style={[styles.row, { flexWrap: 'wrap', gap: 6 }]}>
					<Tag label={ORIGIN_LABELS[originOf(item.source, item.jobSource)]} />
					<Tag label={progress.label} color={tint} />
					{item.joined ? <Tag label="Joined" /> : null}
					<Text style={{ color: theme.muted, fontSize: 12 }}>{new Date(item.createdAt).toLocaleString()}</Text>
				</View>
				{progress.percent !== null && progress.phase !== 'completed' ? (
					<>
						<View style={styles.rowBetween}>
							<Text style={{ color: theme.muted, fontSize: 12, flex: 1 }}>{[progress.step === null ? '' : `Step ${progress.step} of ${progress.totalSteps}`, progress.detail].filter(Boolean).join(' · ')}</Text>
							<Text style={{ color: theme.muted, fontSize: 12 }}>{progress.percent}%</Text>
						</View>
						<View accessibilityRole="progressbar" style={[styles.progressTrack, { marginTop: 0, backgroundColor: theme.border }]}><View style={[styles.progressFill, { width: `${progress.percent}%`, backgroundColor: theme.accent }]} /></View>
					</>
				) : null}
				{item.status_message && !progress.terminal ? <Text style={{ color: theme.muted, fontSize: 12.5 }}>{item.status_message}</Text> : null}
				{item.status === 'failed' && item.error ? <Text style={{ color: theme.danger, fontSize: 12.5 }}>{item.error}</Text> : null}
			</ActionRow>
		);
	};

	if (!hasRd) return <Screen edges={edges}><TvHeading title="Transfers" /><EmptyState title="No Real-Debrid account" detail="Transfers go to Real-Debrid. Connect it in Accounts to see yours." /></Screen>;
	return (
		<Screen edges={edges}>
			<TvHeading title="Transfers" />
			{Platform.isTV && pages.length < 2 && !next ? null : (
				<View style={[styles.row, { flexWrap: 'wrap', paddingHorizontal: PADDING, paddingVertical: 8 }]}>
					{Platform.isTV ? null : <SmallButton icon="upload" label="Send an NZB" accessibilityLabel="Send an NZB file to Real-Debrid" onPress={() => void pickNzb()} />}
					{pages.length > 2 ? <FilterButton label="Newest" active={false} onPress={() => turn([FIRST])} /> : null}
					{pages.length > 1 ? <FilterButton label="Newer" active={false} onPress={() => turn(pages.slice(0, -1))} /> : null}
					{next ? <FilterButton label="Older" active={false} onPress={() => turn([...pages, { cursor: next, start: page.start + (rows?.length ?? 0) }])} /> : null}
					{(pages.length > 1 || next) && rows?.length ? <Text style={{ color: theme.muted, fontSize: 12.5 }}>{page.start + 1}–{page.start + rows.length}</Text> : null}
				</View>
			)}
			{error ? <ErrorBanner message={`Could not load your transfers: ${error}`} actionLabel="Retry" onAction={() => void refresh()} /> : null}
			{degraded ? <Text style={{ color: theme.muted, fontSize: 12.5, paddingHorizontal: PADDING, paddingBottom: 6 }}>A transfer service is unreachable, so this list may be incomplete. Its jobs keep running.</Text> : null}
			{!rows ? (error ? null : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />) : (
				<FlatList
					data={rows}
					keyExtractor={(item) => `${item.source}:${item.id}`}
					renderItem={row}
					refreshControl={<RefreshControl refreshing={pulling} tintColor={theme.accent} onRefresh={() => { setPulling(true); void refresh().finally(() => setPulling(false)); }} />}
					contentContainerStyle={{ paddingBottom: 24 }}
					ListEmptyComponent={error ? undefined : <EmptyState title={pages.length > 1 ? 'No older transfers' : 'No transfers yet'} detail={pages.length > 1 ? undefined : 'Send a TorBox item from your library.'} />}
				/>
			)}
			{nzb ? <NzbSheet nzb={nzb} onClose={() => { setNzb(null); void refresh(); }} /> : null}
		</Screen>
	);
}

/** The NZB's title files the finished release under it for everyone; without one it only reaches this account. */
function NzbSheet({ nzb, onClose }: { nzb: { name: string; nzbText: string }; onClose: () => void }) {
	const theme = useAppTheme();
	const { browserState, loginScope } = useApp();
	const { read, sponsorToken } = useKeys();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const upload = async (pick?: TitlePick) => {
		setBusy(true);
		setError('');
		const still = loginScope('rd');
		try {
			const { rd } = await read();
			if (!rd) throw new Error('Connect Real-Debrid in Accounts first.');
			const state = await browserState();
			const [clientId, clientSecret, refreshToken] = ['rd:clientId', 'rd:clientSecret', 'rd:refreshToken'].map((key) => readValue(state[key]));
			const [sponsor, proof] = [await sponsorToken(), await appTokenHeaders()];
			if (!still()) throw new Error('The account or the DMM server changed. Try again.');
			await uploadNzb({ ...nzb, rdKey: rd, oauth: clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null, imdbId: pick?.imdbId, returnPath: pick?.kind ? pageOf(pick.kind, pick.imdbId, releaseSeason(nzb.name) ?? undefined) : undefined }, sponsor, undefined, proof);
			onClose();
		} catch (caught) {
			setError(errorText(caught));
			setBusy(false);
		}
	};
	return (
		<Sheet title="Which title is it?" detail={nzb.name} onClose={onClose}>
			{busy ? <ActivityIndicator color={theme.accent} /> : <TitlePicker initial={nameOf(nzb.name)} onPick={(pick) => void upload(pick)} />}
			{error ? <Text style={[styles.inlineError, { color: theme.danger }]}>{error}</Text> : null}
			{busy ? null : <SmallButton label="Send without a title" onPress={() => void upload()} />}
		</Sheet>
	);
}

/** Held here, not in the shared screens showing it, so that the Apple bundle does not carry it. */
export const SEND_LABEL = 'Send to Real-Debrid';

/**
 * DMM web's "Send to Real-Debrid" for one release TorBox holds: pick its title, then it is started, or the transfer
 * already running is joined. Any screen can open it (`discovery.SendToRd`) where `discovery.canSendToRd` says so.
 */
export function SendToRd({ item, onClose }: { item: Pick<LibraryItem, 'title' | 'filename' | 'hash' | 'size'> & Partial<LibraryItem>; onClose: () => void }) {
	const theme = useAppTheme();
	const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
	const { titles } = useApp();
	const { send } = useSend();
	const [state, setState] = useState<'pick' | 'sending' | 'started' | 'done'>('pick');
	const [error, setError] = useState('');
	const start = async (pick: TitlePick) => {
		setState('sending');
		setError('');
		try {
			// No page is named with it, as on DMM web: a title picked by hand must not file the release for everybody.
			setState(await send({ hash: item.hash, imdbId: pick.imdbId, title: item.title || item.filename, sizeBytes: item.size || undefined }));
		} catch (caught) {
			setError(errorText(caught));
			setState('pick');
		}
	};
	const known = item.id ? titles.identification(item as LibraryItem)?.title : undefined;
	return (
		<Sheet title={state === 'started' ? 'Transfer started' : state === 'done' ? 'In your Real-Debrid library' : SEND_LABEL} detail={item.title} onClose={onClose}>
			{state === 'pick' ? <TitlePicker initial={known ?? nameOf(item.filename || item.title)} onPick={(pick) => void start(pick)} /> : null}
			{state === 'sending' ? <ActivityIndicator color={theme.accent} /> : null}
			{error ? <Text style={[styles.inlineError, { color: theme.danger }]}>{error}</Text> : null}
			{state === 'started' ? <SmallButton label="Follow it on Transfers" onPress={() => { onClose(); navigation.navigate('Transfers'); }} /> : null}
		</Sheet>
	);
}
