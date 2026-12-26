import { useMemo, useState } from 'react';
import { Alert, Platform, ScrollView, Text, View } from 'react-native';
import { saveFiles } from '../deviceFiles';
import { presetSources, stackFromLink, toggleStackSource, withSources } from '../setup';
import { useAppTheme } from '../theme';
import { DMM_ORIGIN } from '../tvLink';
import { ActionSheet, DropdownChip, FilterButton, styles, type SheetAction } from '../ui';
import { rexZurgScripts } from '../web/rexZurgScripts';
import { githubLogin, plexAddress, previewStack, projectFiles, projectName, projectZip, providers, publicReference, rexReference, sourceIds, stackError, zurgReference, type Source, type Stack } from '../web/utils/rexCompose';
import { initialForm, setupHash } from '../web/utils/rexComposeLink';
import { CopyRow, Heading, Mono, Note, reasonOf, ToolButton, ToolField, ToolPage, ToolSwitch, useOpenLink, Wrap } from './toolParts';

const HELPERS = { setup: rexZurgScripts.setup, webdavSetup: rexZurgScripts.webdav, plexSetup: rexZurgScripts.plex };
const VERSIONS = [
	['2.x', 'zurg 2.x + rex', 'Any provider or Usenet, in Plex apps. Needs zurg 2.x access.'],
	['1.x-rex', 'zurg 1.x + rex', 'Real-Debrid, in Plex apps. All images are public.'],
	['1.x-plex', 'zurg 1.x + Plex', 'Real-Debrid folders for a new Plex Media Server. All images are public.'],
] as const;

/** DMM web's /rex-zurg: writes a Docker Compose project. Logins are asked for on the server, never here. */
export function ComposeScreen() {
	const theme = useAppTheme();
	const [stack, setStack] = useState<Stack>(initialForm.stack);
	const [more, setMore] = useState(false);
	const [file, setFile] = useState('');
	const [sheet, setSheet] = useState<{ title: string; actions: SheetAction[] } | null>(null);
	const [busy, setBusy] = useState(false);
	const [link, setLink] = useState('');
	const change = (patch: Partial<Stack>) => setStack((current) => ({ ...current, ...patch }));
	const { sources, news, webdav } = stack;
	const plex = stack.version === '1.x-plex';
	const legacy = stack.version !== '2.x';
	const chosen = sourceIds.filter((id) => sources[id] !== undefined);
	const name = projectName(stack);
	const error = stackError(stack);
	const files = useMemo(() => {
		const shown = previewStack(stack);
		return stackError(shown) ? null : projectFiles(shown, HELPERS);
	}, [stack]);
	const shownFile = files && file in files ? file : 'compose.yaml';

	const pick = <T extends string>(title: string, value: T, options: Record<T, string>, set: (value: T) => void) => (
		<View style={[styles.rowBetween, { minHeight: 40, gap: 12 }]}>
			<Text style={{ color: theme.text, fontSize: 15, flex: 1 }}>{title}</Text>
			<DropdownChip label={options[value]} active={false} onPress={() => setSheet({ title, actions: (Object.entries(options) as [T, string][]).map(([id, label]) => ({ label, checked: id === value, onPress: () => set(id) })) })} />
		</View>
	);
	const openLink = () => {
		const opened = stackFromLink(link);
		if (!opened) return Alert.alert('That is not a setup link', 'Copy the whole address, from DMM web or from this page.');
		setStack(opened);
		setLink('');
		Alert.alert('Settings opened', 'This page shows the settings of the link now.');
	};
	const save = async () => {
		setBusy(true);
		try {
			if (await saveFiles([{ name: `${name}.zip`, mimeType: 'application/zip', content: projectZip(projectFiles(stack, HELPERS), name) }])) Alert.alert('Saved', `${name}.zip`);
		} catch (caught) {
			Alert.alert('Could not save', reasonOf(caught));
		} finally {
			setBusy(false);
		}
	};

	return (
		<ToolPage title="zurg with rex or Plex">
			<Wrap>{VERSIONS.map(([version, label]) => <FilterButton key={version} label={label} active={version === stack.version} onPress={() => change({ version })} />)}</Wrap>
			<Note>{VERSIONS.find(([version]) => version === stack.version)![2]}</Note>
			<ToolField label="Private IP of the Linux server" value={stack.lan} onChange={(lan) => change({ lan: lan.trim() })} placeholder="192.168.1.20" />
			{plex ? <ToolField label="Plex port" value={stack.plexPort} onChange={(plexPort) => change({ plexPort })} numeric /> : <ToolField label="rex port" value={stack.port} onChange={(port) => change({ port })} numeric />}
			{legacy ? (
				<>
					<ToolField label="zurg WebDAV port" value={webdav.port} onChange={(port) => change({ webdav: { ...webdav, port } })} numeric />
					{plex ? <ToolSwitch title="Let my home network use WebDAV" value={webdav.share} onChange={(share) => change({ webdav: { ...webdav, share } })} detail={webdav.share ? 'Setup asks for a username and password. Never forward this port.' : undefined} /> : <ToolField label="Addon port" value={stack.addonPort} onChange={(addonPort) => change({ addonPort })} numeric />}
				</>
			) : (
				<>
					<View style={styles.rowBetween}><Heading>Sources</Heading><ToolButton label="Usual four" accessibilityLabel="Choose Real-Debrid, AllDebrid, TorBox and Usenet" onPress={() => setStack(withSources(stack, presetSources(sources)))} /></View>
					<Wrap>{sourceIds.map((id) => <FilterButton key={id} label={providers[id].label} active={sources[id] !== undefined} onPress={() => setStack(toggleStackSource(stack, id))} />)}</Wrap>
					{sources.usenet !== undefined ? (
						<>
							<ToolField label="Usenet server" value={news.host} onChange={(host) => change({ news: { ...news, host: host.trim() } })} placeholder="news.example.com" />
							<ToolField label="Usenet port" value={news.port} onChange={(port) => change({ news: { ...news, port } })} numeric />
							<ToolField label="Connections" value={news.connections} onChange={(connections) => change({ news: { ...news, connections } })} numeric />
							<ToolSwitch title="TLS" value={news.tls} onChange={(tls) => change({ news: { ...news, tls, port: tls ? '563' : '119' } })} />
						</>
					) : null}
				</>
			)}
			<Wrap><FilterButton label={more ? 'Fewer settings' : 'More settings'} active={more} onPress={() => setMore(!more)} /></Wrap>
			{more ? (
				<>
					{plex ? null : (
						<>
							<ToolField label="Server name in Plex" value={stack.name} onChange={(next) => change({ name: next })} placeholder="The server's own" />
							{pick('Found by Plex apps at home', stack.discovery, { auto: 'Automatic', on: 'On', off: 'Off' }, (discovery) => change({ discovery }))}
							<ToolSwitch title="Reach it from outside (rex-direct)" value={stack.direct} onChange={(direct) => change({ direct })} />
							{stack.direct ? <ToolField label="Outside port, if another" value={stack.outsidePort} onChange={(outsidePort) => change({ outsidePort })} placeholder={stack.port} numeric /> : null}
							<ToolField label="Your own certificate's hostname" value={stack.tlsHost} onChange={(tlsHost) => change({ tlsHost: tlsHost.trim() })} placeholder="rex.example.com" />
							{stack.tlsHost ? <Note>Put fullchain.pem and privkey.pem in the tls folder before you start it.</Note> : null}
							{pick('Transcoding', stack.transcode, { cpu: 'Processor', gpu: 'Intel or AMD GPU', off: 'Off' }, (transcode) => change({ transcode }))}
						</>
					)}
					{legacy ? null : (
						<>
							<ToolSwitch title="Libraries for each source" value={stack.split} onChange={(split) => change({ split })} />
							{pick('Fetch your DMM Wanted list with', stack.wanted, Object.fromEntries([['', 'Nothing'], ...chosen.map((id) => [id, providers[id].label])]) as Record<Source | '', string>, (wanted) => change({ wanted }))}
							{pick('File details in memory', stack.detail, { resident: 'Always', auto: 'Until memory is short', lazy: 'While in use' }, (detail) => change({ detail }))}
							{pick('Scans at once per source', stack.workers, { '1': '1', '2': '2', '4': '4', '8': '8' }, (workers) => change({ workers }))}
						</>
					)}
					{pick('Look for changes every', stack.refresh, { '15': '15 seconds', '30': '30 seconds', '60': 'Minute', '300': '5 minutes' }, (refresh) => change({ refresh }))}
					<ToolSwitch title="Only the biggest file of a movie" value={stack.largest} onChange={(largest) => change({ largest })} />
					{legacy || chosen.some((id) => id !== 'usenet' && id !== 'tbnzb') ? <ToolSwitch title="Repair broken torrents" value={legacy ? webdav.repair : stack.repair} onChange={(repair) => change(legacy ? { webdav: { ...webdav, repair } } : { repair })} detail="Only one zurg should do this per account." /> : null}
				</>
			) : null}

			<Heading>Files</Heading>
			{error ? <Note danger>{error}</Note> : null}
			{Platform.isTV ? null : <Wrap><ToolButton kind="primary" icon="download" label={busy ? 'Saving…' : `Save ${name}.zip`} disabled={busy || Boolean(error)} onPress={() => void save()} /></Wrap>}
			{files ? (
				<>
					<Wrap><DropdownChip label={shownFile} active={false} onPress={() => setSheet({ title: 'File', actions: Object.keys(files).map((entry) => ({ label: entry, checked: entry === shownFile, onPress: () => setFile(entry) })) })} />{error ? <Note>Example values</Note> : null}</Wrap>
					<ScrollView nestedScrollEnabled style={{ maxHeight: 220, borderWidth: 1, borderColor: theme.border, borderRadius: 10, backgroundColor: theme.surface }} contentContainerStyle={{ padding: 10 }}>
						<Mono>{files[shownFile]}</Mono>
					</ScrollView>
				</>
			) : null}
			<CopyRow label="Setup link, with these addresses in it" value={`${DMM_ORIGIN}/rex-zurg${setupHash({ ...initialForm, stack })}`} />
			<ToolField label="Open a setup link" value={link} onChange={setLink} placeholder={`${DMM_ORIGIN}/rex-zurg#setup=1…`} onSubmit={openLink} />
			<Wrap><ToolButton label="Open" accessibilityLabel="Open the setup link" disabled={!link.trim()} onPress={openLink} /></Wrap>
			<Steps stack={stack} />
		</ToolPage>
	);
}

function Steps({ stack }: { stack: Stack }) {
	const open = useOpenLink();
	const plex = stack.version === '1.x-plex';
	const legacy = stack.version !== '2.x';
	return (
		<>
			<Heading>On the server</Heading>
			<Note>{`Linux with Docker Compose 2 and Python 3.8. Unpack the zip in a private folder and open ${projectName(stack)}.`}</Note>
			{plex ? (
				<>
					<CopyRow block label="1. Enter your Real-Debrid token when asked" value={'docker compose pull\npython3 setup.py'} />
					<Note>{`2. Paste a new Plex claim code when asked.${stackError(stack) ? '' : ` Then open ${plexAddress(stack)}/web.`}`}</Note>
					<CopyRow block label="3. Add these folders as libraries; leave automatic trash emptying off" value={'/media/zurg/movies\n/media/zurg/shows'} />
				</>
			) : (
				<>
					{legacy ? <Note>1. Have your Real-Debrid token ready. Use Real-Debrid from one public IP only.</Note> : <CopyRow block label="1. Sign in with the GitHub account that has zurg 2.x access; the password is a classic token with read:packages and repo" value={githubLogin} />}
					<CopyRow block label="2. Answer the questions, then start it" value={'python3 setup.py\ndocker compose up -d'} />
					<CopyRow block label="3. Claim rex with a new Plex account, then share its libraries with yours" value={'python3 setup.py claim\npython3 setup.py check'} />
				</>
			)}
			<Wrap>
				{legacy ? <ToolButton label="Real-Debrid token" onPress={() => open('Real-Debrid token', 'https://real-debrid.com/apitoken')} /> : null}
				<ToolButton label="Plex claim code" onPress={() => open('Plex claim code', 'https://www.plex.tv/claim')} />
				<ToolButton label="zurg settings" onPress={() => open('zurg settings', legacy ? publicReference : zurgReference)} />
				{plex ? null : <ToolButton label="rex setup" onPress={() => open('rex setup', rexReference)} />}
			</Wrap>
		</>
	);
}
