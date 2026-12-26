import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Platform, Text, View } from 'react-native';
import { useApp } from '../AppContext';
import { downloadEmbyPlugin, embyCommands, EMBY_FOLDERS, FEEDS, fetchEmbyPlugins, fetchGrabs, fetchLinkedKeys, jellyfinUrl, linkKey, MCP_KEYS, mcpCommand, mcpUrl, NEWZNAB_CATEGORIES, NEWZNAB_LIMITS, newznabUrl, PLUGINS, SAB_CATEGORIES, sabForm, testSab, TORZNAB_CATEGORIES, TORZNAB_LIMITS, torznabUrl, unlinkKey, type Check, type Feed, type LinkedKey, type McpHeader, type EmbyPlugin } from '../connect';
import { saveFiles } from '../deviceFiles';
import type { RootStackParamList } from '../navigation';
import { APPS, type ConnectApp } from '../setup';
import type { SponsorAccount } from '../sponsor';
import { useAppTheme } from '../theme';
import { DropdownChip, ActionSheet, FilterButton, Icon, styles } from '../ui';
import { magicMountRoot } from '../web/services/sabnzbdProxy';
import { LIVE_SERVICE_KEY_SOURCES, LIVE_SERVICE_LABELS, TORZNAB_LIVE_SERVICES, type TorznabLiveService } from '../web/utils/sponsorProviders';
import { useRead } from './ExploreScreen';
import { SponsorKey } from './PrefsScreen';
import { CopyRow, Heading, Note, reasonOf, ToolButton, ToolField, ToolPage, ToolSwitch, Wrap } from './toolParts';

const NAMES: Record<ConnectApp, string> = { torznab: 'Torrents (Torznab)', newznab: 'Usenet (Newznab)', sabnzbd: 'SABnzbd', jellyfin: 'Jellyfin', emby: 'Emby', mcp: 'AI apps (MCP)' };
const NO_KEY = 'YOUR_DMM_API_KEY';
type Keyed = { apiKey: string; sponsor: SponsorAccount | null };

/** DMM web's /torznab, /newznab, /sabnzbd, /jellyfin, /emby and /mcp pages. */
export function ConnectScreen({ navigation, route }: NativeStackScreenProps<RootStackParamList, 'ConnectApps'>) {
	const app = route.params?.app ?? 'torznab';
	const { sponsor } = useApp();
	useSyncExternalStore(sponsor ? sponsor.subscribe : () => () => undefined, sponsor ? sponsor.getVersion : () => 0);
	const apiKey = sponsor?.apiKey ?? '';
	const keyed: Keyed = { apiKey: apiKey || NO_KEY, sponsor: apiKey ? sponsor : null };
	return (
		<ToolPage title="Connect other apps">
			<Wrap>{APPS.map((id) => <FilterButton key={id} label={NAMES[id]} active={id === app} onPress={() => navigation.setParams({ app: id })} />)}</Wrap>
			{apiKey ? null : sponsor ? <SponsorKey /> : <Note>{`Put your DMM API key where it says ${NO_KEY}.`}</Note>}
			{app === 'torznab' ? <Torznab {...keyed} /> : app === 'newznab' ? <Newznab {...keyed} /> : app === 'sabnzbd' ? <Sabnzbd {...keyed} /> : app === 'jellyfin' ? <Jellyfin {...keyed} /> : app === 'emby' ? <Emby {...keyed} /> : <Mcp {...keyed} />}
		</ToolPage>
	);
}

const ApiKey = ({ apiKey }: { apiKey: string }) => <CopyRow label="API key" value={apiKey} secret={apiKey === NO_KEY ? undefined : apiKey} />;

function Torznab({ apiKey, sponsor }: Keyed) {
	const [services, setServices] = useState<Feed[]>([]);
	const [cached, setCached] = useState(false);
	const toggle = (id: Feed) => setServices((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
	return (
		<>
			<Note>Prowlarr, Radarr, Sonarr, Lidarr or Readarr: add a Generic Torznab indexer.</Note>
			<Wrap>{FEEDS.map(({ id, name }) => <FilterButton key={id} label={name} active={services.includes(id)} onPress={() => toggle(id)} />)}</Wrap>
			<ToolSwitch title="Only cached releases" value={cached} onChange={setCached} detail={services.length ? '100 seeders means cached on one of these.' : '100 seeders means cached on Real-Debrid or AllDebrid.'} />
			<CopyRow label="URL" value={torznabUrl(services, cached)} />
			<CopyRow label="API path" value="/api" />
			<ApiKey apiKey={apiKey} />
			<Note>{`${TORZNAB_CATEGORIES}. ${TORZNAB_LIMITS}. Sonarr refuses packs of several seasons.`}</Note>
			{sponsor ? <ProviderKeys sponsor={sponsor} /> : null}
		</>
	);
}

/** TorBox, Premiumize and Offcloud answer only to an account's own key, so DMM holds one for the feeds above. */
function ProviderKeys({ sponsor }: { sponsor: SponsorAccount }) {
	const theme = useAppTheme();
	const token = async () => {
		const value = await sponsor.token();
		if (!value) throw new Error('This sponsorship is not active right now.');
		return value;
	};
	const { data, error, reload } = useRead('keys', async () => fetchLinkedKeys(await token()));
	const [changed, setChanged] = useState<LinkedKey[] | null>(null);
	const [drafts, setDrafts] = useState<Partial<Record<TorznabLiveService, string>>>({});
	const [busy, setBusy] = useState('');
	const [failed, setFailed] = useState('');
	const linked = changed ?? data;
	const act = async (service: TorznabLiveService, run: (sponsorToken: string) => Promise<LinkedKey[]>) => {
		setBusy(service);
		setFailed('');
		try {
			setChanged(await run(await token()));
			setDrafts((current) => ({ ...current, [service]: '' }));
		} catch (caught) {
			setFailed(reasonOf(caught));
		} finally {
			setBusy('');
		}
	};
	return (
		<>
			<Heading>Provider keys</Heading>
			<Note>These three feeds need that provider's key saved at DMM.</Note>
			{error || failed ? <Note danger>{error || failed}</Note> : null}
			{error ? <Wrap><ToolButton label="Retry" onPress={reload} /></Wrap> : null}
			{linked ? TORZNAB_LIVE_SERVICES.map((service) => {
				const name = LIVE_SERVICE_LABELS[service];
				const row = linked.find((entry) => entry.service === service);
				const draft = drafts[service] ?? '';
				return row ? (
					<View key={service} style={styles.rowBetween}>
						<Text style={{ color: theme.text, fontSize: 15, flex: 1 }}>{`${name} · ${row.hint}`}</Text>
						<ToolButton kind="danger" label="Unlink" accessibilityLabel={`Unlink ${name} key`} disabled={Boolean(busy)} onPress={() => void act(service, (sponsorToken) => unlinkKey(sponsorToken, service))} />
					</View>
				) : (
					<View key={service} style={{ gap: 6 }}>
						<ToolField label={`${name} API key`} value={draft} onChange={(text) => setDrafts({ ...drafts, [service]: text })} placeholder={LIVE_SERVICE_KEY_SOURCES[service]} secret />
						{draft.trim() ? <Wrap><ToolButton label={busy === service ? 'Checking…' : 'Link'} accessibilityLabel={`Link ${name} key`} disabled={Boolean(busy)} onPress={() => void act(service, (sponsorToken) => linkKey(sponsorToken, service, draft))} /></Wrap> : null}
					</View>
				);
			}) : null}
		</>
	);
}

function Newznab({ apiKey, sponsor }: Keyed) {
	return (
		<>
			<Note>Prowlarr, Radarr, Sonarr or NZBHydra: add a Generic Newznab indexer.</Note>
			<CopyRow label="URL" value={newznabUrl()} />
			<CopyRow label="API path" value="/api" />
			<ApiKey apiKey={apiKey} />
			<CopyRow label="URL for AIOStreams" value={`${newznabUrl()}/api`} />
			<Note>{`${NEWZNAB_CATEGORIES}. ${NEWZNAB_LIMITS}.`}</Note>
			{sponsor ? <Grabs sponsor={sponsor} /> : null}
		</>
	);
}
function Grabs({ sponsor }: { sponsor: SponsorAccount }) {
	const { data, error, loading, reload } = useRead('grabs', async () => {
		const token = await sponsor.token();
		if (!token) throw new Error('This sponsorship is not active right now.');
		return fetchGrabs(token);
	});
	return <Wrap>{error ? <Note danger>{error}</Note> : <Note>{data ?? 'Reading the grab count…'}</Note>}<ToolButton label="Refresh" disabled={loading} onPress={reload} /></Wrap>;
}

function Sabnzbd({ apiKey }: Keyed) {
	const theme = useAppTheme();
	const [token, setToken] = useState('');
	const [root, setRoot] = useState('/mnt/zurg/__all__');
	const [withKey, setWithKey] = useState(true);
	const [category, setCategory] = useState('*');
	const [categories, setCategories] = useState(SAB_CATEGORIES);
	const [picking, setPicking] = useState(false);
	const [testing, setTesting] = useState(false);
	const [result, setResult] = useState<{ token: Check; service: Check } | null>(null);
	const key = withKey && apiKey !== NO_KEY ? apiKey : '';
	const form = sabForm(root, token, key);
	const magic = magicMountRoot(root);
	// A test that ends after an edit tested something else.
	const edits = useRef(0);
	const change = <T,>(set: (value: T) => void) => (value: T) => { edits.current++; set(value); setResult(null); };
	const test = async () => {
		setTesting(true);
		const tested = edits.current;
		try {
			const answer = await testSab(root, token, key);
			if (tested !== edits.current) return;
			setResult(answer);
			if (answer.categories.length) {
				setCategories(answer.categories);
				if (!answer.categories.includes(category)) setCategory(answer.categories[0]);
			}
		} finally {
			setTesting(false);
		}
	};
	const line = ({ ok, text }: Check) => <View style={styles.row}><Icon name={ok === null ? 'help-circle-outline' : ok ? 'check-circle' : 'close-circle'} size={18} color={ok ? theme.accent : ok === null ? theme.muted : theme.danger} /><Text style={{ color: theme.text, fontSize: 14, flex: 1 }}>{text}</Text></View>;
	return (
		<>
			<Note>Radarr and Sonarr send NZBs to DMM, which puts them on Real-Debrid. They import them from your zurg mount.</Note>
			<ToolField label="Real-Debrid API token (real-debrid.com/apitoken)" value={token} onChange={change(setToken)} secret />
			<Note>Not saved. Leave this screen and it is gone.</Note>
			<ToolField label="Folder of the mount, as Radarr sees it" value={root} onChange={change(setRoot)} />
			{magic ? <Wrap><ToolButton label="Use zurg's magic folder" onPress={() => change(setRoot)(magic)} /></Wrap> : null}
			{apiKey === NO_KEY ? null : <ToolSwitch title="Use your sponsorship" value={withKey} onChange={change(setWithKey)} detail="2 TB a day and a place ahead in the queue; 300 GB without." />}
			<Heading>In Radarr or Sonarr: Download Clients, SABnzbd</Heading>
			<CopyRow label="Host" value={form.host} />
			<CopyRow label="Port" value={form.port} />
			<CopyRow label="Use SSL" value={form.ssl ? 'yes' : 'no'} />
			<CopyRow label="URL base" value={form.urlBase} />
			{form.apiKey ? <CopyRow label="API key" value={form.apiKey} secret={form.apiKey} /> : <Note>Enter the Real-Debrid token to get the API key.</Note>}
			<Wrap><Text style={{ color: theme.text, fontSize: 15 }}>Category</Text><DropdownChip label={category} active={false} onPress={() => setPicking(true)} /></Wrap>
			<Note>Leave the username and password empty.</Note>
			<Wrap><ToolButton kind="primary" label={testing ? 'Testing…' : 'Test these settings'} disabled={testing || !token.trim()} onPress={() => void test()} /></Wrap>
			{result ? <>{line(result.token)}{line(result.service)}</> : null}
			{picking ? <ActionSheet title="Category" actions={categories.map((name) => ({ label: name, checked: name === category, onPress: () => setCategory(name) }))} onClose={() => setPicking(false)} /> : null}
		</>
	);
}

function Jellyfin({ apiKey }: Keyed) {
	return (
		<>
			<Note>Jellyfin 12: Dashboard › Plugins › Manage Repositories › New Repository.</Note>
			<CopyRow label="Repository name" value="zurg for Jellyfin" />
			<CopyRow label="Repository URL" value={jellyfinUrl(apiKey)} secret={apiKey === NO_KEY ? undefined : apiKey} />
			<Note>{`Then install one under Available and restart Jellyfin: ${PLUGINS.map(({ name, account }) => `${name} (${account})`).join(', ')}.`}</Note>
		</>
	);
}

function Emby({ apiKey, sponsor }: Keyed) {
	const theme = useAppTheme();
	const { data: published } = useRead(`emby ${Boolean(sponsor)}`, () => (sponsor ? fetchEmbyPlugins(apiKey) : Promise.resolve<Record<string, EmbyPlugin>>({})));
	const plugins = PLUGINS.flatMap(({ name, account, emby }) => (emby ? [{ name, account, emby }] : []));
	const [chosen, setChosen] = useState<string>(plugins[0].emby);
	const release = published?.[chosen];
	const commands = embyCommands(chosen);
	const [busy, setBusy] = useState(false);
	const save = async () => {
		setBusy(true);
		try {
			const content = await downloadEmbyPlugin(chosen, apiKey);
			if (await saveFiles([{ name: chosen, mimeType: 'application/octet-stream', content }])) Alert.alert('Saved', chosen);
		} catch (caught) {
			Alert.alert('Could not save the plugin', reasonOf(caught));
		} finally {
			setBusy(false);
		}
	};
	return (
		<>
			<Note>Emby 4.9 or newer. Put the plugin in Emby's plugins folder and restart it.</Note>
			<Wrap>{plugins.map(({ account, emby }) => <FilterButton key={emby} label={account} active={emby === chosen} onPress={() => setChosen(emby)} />)}</Wrap>
			{release ? <CopyRow label={`Version ${release.version}, SHA-256`} value={release.sha256} /> : null}
			{sponsor && !Platform.isTV ? <Wrap><ToolButton kind="primary" icon="download" label={busy ? 'Downloading…' : 'Save the plugin'} disabled={busy} onPress={() => void save()} /></Wrap> : null}
			<Heading>On the server</Heading>
			<CopyRow block label="Download" value={commands.download} />
			<Note>It asks for your DMM API key first.</Note>
			{sponsor ? <ApiKey apiKey={apiKey} /> : null}
			<CopyRow block label="Check the download" value={commands.checksum} />
			<CopyRow block label="Install in Docker" value={commands.docker} />
			<Note>Use your container's name in place of emby.</Note>
			<CopyRow block label="Install on Linux" value={commands.linux} />
			<Heading>Plugins folder</Heading>
			{EMBY_FOLDERS.map(([system, folder]) => <View key={system} style={styles.row}><Text style={{ color: theme.muted, fontSize: 13.5, width: 70 }}>{system}</Text><Text selectable={!Platform.isTV} style={{ color: theme.text, fontSize: 13.5, flex: 1 }}>{folder}</Text></View>)}
		</>
	);
}

function Mcp({ apiKey }: Keyed) {
	const [headers, setHeaders] = useState<McpHeader[]>([]);
	const toggle = (header: McpHeader) => setHeaders((current) => (current.includes(header) ? current.filter((entry) => entry !== header) : [...current, header]));
	return (
		<>
			<Note>Lets an AI app search DMM and, with a provider's key, use your library.</Note>
			<CopyRow label="Server URL" value={mcpUrl()} />
			<CopyRow label="Header x-api-key" value={apiKey} secret={apiKey === NO_KEY ? undefined : apiKey} />
			<Heading>Claude Code</Heading>
			<Wrap>{MCP_KEYS.map(({ header, name }) => <FilterButton key={header} label={name} active={headers.includes(header)} onPress={() => toggle(header)} />)}</Wrap>
			<CopyRow block label="Command" value={mcpCommand(apiKey, headers)} secret={apiKey === NO_KEY ? undefined : apiKey} />
			<Note>{`120 requests a minute, ${TORZNAB_LIMITS.replace(' a minute', '')} shared with Torznab.`}</Note>
		</>
	);
}
