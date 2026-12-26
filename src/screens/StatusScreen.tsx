import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Fragment, useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import type { RootStackParamList } from '../navigation';
import { fetchCdnNodes, fetchHistory, fetchStatus, isStale, RANGES, testCdnNode, type CdnNode, type CdnResult, type Health, type History, type Range, type RegionRate } from '../status';
import { useAppTheme, type AppTheme } from '../theme';
import { ErrorBanner, FilterButton, Icon, styles, type IconName } from '../ui';
import { useRead } from './ExploreScreen';
import { Heading, Note, reasonOf, ToolButton, ToolPage, Wrap } from './toolParts';

const ICONS: Record<Health, IconName> = { up: 'check-circle', degraded: 'alert', down: 'close-circle', unknown: 'help-circle-outline' };
const color = (theme: AppTheme, health: Health): string => (health === 'up' ? (theme.dark ? '#4ade80' : '#15803d') : health === 'degraded' ? (theme.dark ? '#fbbf24' : '#b45309') : health === 'down' ? theme.danger : theme.muted);
const REFRESH_MS = 60_000;
const ago = (time: number, now: number): string => {
	const minutes = Math.max(0, Math.round((now - time) / 60_000));
	return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
};

/** DMM web's "Is Real-Debrid / TorBox down or just me?". */
export function StatusScreen({ route }: NativeStackScreenProps<RootStackParamList, 'ServiceStatus'>) {
	const { service } = route.params;
	const theme = useAppTheme();
	const { data, error, loading, reload } = useRead(service, () => fetchStatus(service));
	const [all, setAll] = useState(false);
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => { setNow(Date.now()); reload(); }, REFRESH_MS);
		return () => clearInterval(timer);
	}, [reload]);
	const line = (name: string, health: Health, value: string, detail?: string) => (
		<View key={name} style={[styles.row, { minHeight: 34 }]}>
			<Icon name={ICONS[health]} size={18} color={color(theme, health)} />
			<View style={{ flex: 1 }}>
				<Text style={{ color: theme.text, fontSize: 14.5 }}>{name}</Text>
				{detail ? <Note>{detail}</Note> : null}
			</View>
			<Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>{value}</Text>
		</View>
	);
	// Trouble first: a list of calls that work is only worth a look when asked for.
	const rows = data ? (all ? data.rows : data.rows.filter(({ health }) => health !== 'up')) : [];
	return (
		<ToolPage title={service === 'rd' ? 'Real-Debrid status' : 'TorBox status'}>
			{error ? <ErrorBanner message={error} actionLabel="Retry" onAction={reload} busy={loading} /> : null}
			{!data && !error ? <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} /> : null}
			{data ? (
				<>
					<View style={[styles.row, { gap: 10 }]}>
						<Icon name={ICONS[data.health]} size={30} color={color(theme, data.health)} />
						<View style={{ flex: 1 }}>
							<Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: '700' }}>{data.title}</Text>
							{data.checkedAt === null ? null : <Note>{`Checked ${ago(data.checkedAt, now)}${isStale(data, now) ? '; may be out of date' : ''}`}</Note>}
						</View>
						<ToolButton label={loading ? 'Refreshing…' : 'Refresh'} disabled={loading} onPress={() => { setNow(Date.now()); reload(); }} />
					</View>
					{data.measures.map(({ name, health, value, detail }) => line(name, health, value, detail))}
					{rows.map(({ name, health, value }) => line(name, health, value))}
					{data.rows.length ? <Wrap><FilterButton label={all ? 'Problems only' : `All ${data.rows.length} details`} active={all} onPress={() => setAll(!all)} /></Wrap> : null}
				</>
			) : null}
			{service === 'tb' ? <FromHere /> : null}
			<Histories service={service} />
		</ToolPage>
	);
}

/** Whether this device reaches TorBox's download servers. Nothing of it is sent to DMM. */
function FromHere() {
	const theme = useAppTheme();
	const [run, setRun] = useState(0);
	const [nodes, setNodes] = useState<(CdnNode & Partial<CdnResult>)[]>([]);
	const [error, setError] = useState('');
	useEffect(() => {
		let active = true;
		setError('');
		setNodes([]);
		void fetchCdnNodes().then((list) => {
			if (!active) return;
			setNodes(list);
			for (const node of list) void testCdnNode(node).then((result) => active && setNodes((current) => current.map((entry) => (entry.region === node.region ? result : entry))));
		}).catch((caught) => active && setError(reasonOf(caught)));
		return () => { active = false; };
	}, [run]);
	const busy = !error && (nodes.length === 0 || nodes.some(({ ok }) => ok === undefined));
	const reached = nodes.filter(({ ok }) => ok).length;
	return (
		<>
			<View style={styles.rowBetween}>
				<Heading>From this device</Heading>
				<ToolButton label={busy ? 'Testing…' : 'Test again'} disabled={busy} onPress={() => setRun(run + 1)} />
			</View>
			{error ? <Note danger>{error}</Note> : <Note>{busy ? 'Reading one byte from each TorBox region.' : `${reached} of ${nodes.length} regions answered.`}</Note>}
			<Regions list={nodes.map(({ name, closest, ok, value }) => ({ name: `${name}${closest ? ' · nearest' : ''}`, health: ok === undefined ? 'unknown' : ok ? 'up' : 'down', value: value ?? '…' }))} />
		</>
	);
}

function Regions({ list }: { list: readonly RegionRate[] }) {
	const theme = useAppTheme();
	return (
		<View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16 }}>
			{list.map(({ name, health, value }) => (
				<View key={name} style={[styles.row, { minHeight: 28, flexGrow: 1, flexBasis: 280 }]}>
					<Icon name={ICONS[health]} size={16} color={color(theme, health)} />
					<Text numberOfLines={1} style={{ color: theme.text, fontSize: 13.5, flex: 1 }}>{name}</Text>
					<Text style={{ color: theme.muted, fontSize: 13 }}>{value}</Text>
				</View>
			))}
		</View>
	);
}

function Histories({ service }: { service: 'rd' | 'tb' }) {
	const [range, setRange] = useState<Range>('24h');
	const { data, error } = useRead(`${service} ${range}`, () => fetchHistory(service, range));
	return (
		<>
			<Heading>History</Heading>
			<Wrap>{RANGES.map((entry) => <FilterButton key={entry} label={entry} active={entry === range} onPress={() => setRange(entry)} />)}</Wrap>
			{error ? <Note danger>{error}</Note> : null}
			{data?.map((history) => (
				<Fragment key={history.name}>
					<Bars history={history} />
					{history.regions ? <><Note>{`By region, last ${history.regions.hours} hours, from every device that checked`}</Note><Regions list={history.regions.list} /></> : null}
				</Fragment>
			))}
		</>
	);
}

/** One bar for each hour or day, as tall as its success rate. */
function Bars({ history: { name, points, average } }: { history: History }) {
	const theme = useAppTheme();
	const day = (time: string) => new Date(time).toLocaleString([], { month: 'short', day: 'numeric', ...(points.length <= 48 && time.includes('T') && !time.endsWith('T00:00:00.000Z') ? { hour: 'numeric' } : {}) });
	return (
		<View accessible accessibilityLabel={`${name}: ${average === null ? 'no data' : `${(average * 100).toFixed(1)}% on average`}`} style={{ gap: 4 }}>
			<View style={styles.rowBetween}>
				<Text style={{ color: theme.text, fontSize: 14 }}>{name}</Text>
				<Text style={{ color: theme.muted, fontSize: 13 }}>{average === null ? 'No data' : `${(average * 100).toFixed(1)}%`}</Text>
			</View>
			{points.length ? (
				<>
					<View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 40, gap: points.length > 60 ? 0 : 1, borderBottomWidth: 1, borderBottomColor: theme.border }}>
						{points.map(({ time, rate, health }) => <View key={time} style={{ flex: 1, height: `${Math.max(4, rate * 100)}%`, backgroundColor: color(theme, health), opacity: health === 'up' ? 0.6 : 1 }} />)}
					</View>
					<View style={styles.rowBetween}><Note>{day(points[0].time)}</Note><Note>{day(points[points.length - 1].time)}</Note></View>
				</>
			) : null}
		</View>
	);
}
