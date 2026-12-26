import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, Platform, Text, View } from 'react-native';
import { useApp } from '../AppContext';
import { CAST_SERVICES, castName, castSettings, enrolCast, installLinks } from '../cast';
import { castLogin, castStore } from '../castStore';
import type { RootStackParamList } from '../navigation';
import { useAppTheme } from '../theme';
import { ActionSheet, DropdownChip, FilterButton, styles, type SheetAction } from '../ui';
import { webPrefs, type PrefName } from '../webPrefs';
import { openStremio, useCastSettingsSync } from './castParts';
import { EPISODE_SIZES, MOVIE_SIZES, otherStreams, type Choice } from './PrefsScreen';
import { CopyRow, Heading, Note, reasonOf, ToolButton, ToolField, ToolPage, ToolRow, ToolSwitch, useOpenLink, Wrap } from './toolParts';

const save = (name: PrefName, value: string) => void webPrefs.set(name, value).catch((caught) => Alert.alert('Could not save the setting', reasonOf(caught)));

/** DMM web's /stremio pages: one Stremio addon per account. */
export function CastScreen({ navigation, route }: NativeStackScreenProps<RootStackParamList, 'Cast'>) {
	const { service } = route.params;
	const theme = useAppTheme();
	const app = useApp();
	const { sponsor, snapshot } = app;
	useSyncExternalStore(webPrefs.subscribe, webPrefs.getVersion);
	useCastSettingsSync();
	const [state, setState] = useState<{ service: string; account: string | null; token: string | null } | null>(null);
	const [read, setRead] = useState(0);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [sheet, setSheet] = useState<{ title: string; actions: SheetAction[] } | null>(null);
	const connected = service === 'en' || snapshot.connected[service];

	useEffect(() => {
		let active = true;
		setError('');
		void (async () => {
			const login = connected ? await castLogin(service, app).catch(() => null) : null;
			const token = login ? await castStore.token(service, login) : null;
			if (active) setState({ service, account: login ? (login.label ?? castName(service)) : null, token });
		})();
		return () => { active = false; };
		// `app` changes with every library refresh; the login does not.
	}, [service, connected, read]);

	const setUp = async () => {
		setBusy(true);
		setError('');
		try {
			const login = await castLogin(service, app);
			if (!login) throw new Error(`Sign in to ${castName(service)} first.`);
			await webPrefs.load();
			await castStore.setToken(service, login, await enrolCast(service, login, castSettings(service, webPrefs), (await sponsor?.token()) ?? null));
			setRead((current) => current + 1);
		} catch (caught) {
			setError(reasonOf(caught));
		} finally {
			setBusy(false);
		}
	};
	const pick = (name: PrefName, title: string, choices: Choice[]) => {
		const value = webPrefs.get(name);
		return (
			<View style={[styles.rowBetween, { minHeight: 40, gap: 12 }]}>
				<Text style={{ color: theme.text, fontSize: 15, flex: 1 }}>{title}</Text>
				<DropdownChip label={choices.find(([id]) => id === value)?.[1] ?? value} active={false} onPress={() => setSheet({ title, actions: choices.map(([id, label]) => ({ label, checked: id === value, onPress: () => save(name, id) })) })} />
			</View>
		);
	};
	const current = state?.service === service ? state : null;

	return (
		<ToolPage title="DMM Cast">
			<Wrap>{CAST_SERVICES.map(({ id, name }) => <FilterButton key={id} label={name} active={id === service} onPress={() => navigation.setParams({ service: id })} />)}</Wrap>
			{!current ? <ActivityIndicator style={{ marginTop: 16 }} color={theme.accent} /> : !current.account ? (
				service === 'en' ? <EasynewsForm onSaved={() => setRead(read + 1)} /> : (
					<>
						<Note>{`${castName(service)} is not connected.`}</Note>
						<Wrap><ToolButton kind="primary" label="Open Accounts" onPress={() => navigation.navigate('Main', { screen: 'Accounts' })} /></Wrap>
					</>
				)
			) : current.token ? (
				<Installed key={service} service={service} token={current.token} />
			) : (
				<>
					<Note>{`Makes a Stremio addon that plays what you cast from ${castName(service)}. DMM stores this login to do it.`}</Note>
					<Wrap><ToolButton kind="primary" icon="cast" label={busy ? 'Setting up…' : 'Set up'} disabled={busy} onPress={() => void setUp()} /></Wrap>
				</>
			)}
			{error ? <Note danger>{error}</Note> : null}
			{service === 'dl' && current?.account ? <Note>Debrid-Link has no cache check: each new release cast uses one of its 50 torrents a day.</Note> : null}
			{current?.account ? (
				<>
					<ToolRow icon="playlist-edit" title="Cast links" detail="See and delete what you cast" onPress={() => navigation.navigate('CastLinks', { service })} />
					{service === 'en' || current.token ? (
						<Wrap>
							{current.token ? <ToolButton label={busy ? 'Setting up…' : 'Set up again'} accessibilityLabel="Set up this addon again" disabled={busy} onPress={() => void setUp()} /> : null}
							{service === 'en' ? <ToolButton kind="danger" label="Forget Easynews login" onPress={() => void castStore.setEasynews(null).then(() => setRead(read + 1))} /> : null}
						</Wrap>
					) : null}
				</>
			) : null}
			<Heading>Streams in Stremio</Heading>
			{pick('movieMaxSize', 'Biggest movie', MOVIE_SIZES)}
			{pick('episodeMaxSize', 'Biggest episode', EPISODE_SIZES)}
			{pick('otherStreamsLimit', 'Other streams', otherStreams(sponsor?.active ?? false))}
			<ToolSwitch title={service === 'en' ? 'Hide “Cast a file from Easynews”' : 'Hide “Cast a file inside a torrent”'} value={webPrefs.on('hideCastOption')} onChange={(next) => save('hideCastOption', String(next))} />
			<ToolSwitch title={`Hide 4K on ${castName(service)}`} value={webPrefs.get(`hide4k:${service}`) === 'true'} onChange={(next) => save(`hide4k:${service}`, String(next))} />
			{sheet ? <ActionSheet title={sheet.title} actions={sheet.actions} onClose={() => setSheet(null)} /> : null}
		</ToolPage>
	);
}

function Installed({ service, token }: { service: RootStackParamList['Cast']['service']; token: string }) {
	const open = useOpenLink();
	const [catalogs, setCatalogs] = useState(true);
	const links = installLinks(service, token, catalogs);
	return (
		<>
			<CopyRow label="Addon address" value={links.manifest} secret={token} />
			<Note>Private: anyone with this address can play from your account.</Note>
			<ToolSwitch title="Catalogs on Stremio's home" value={catalogs} onChange={setCatalogs} />
			<Wrap>
				<ToolButton kind="primary" icon="open-in-new" label="Open in Stremio" onPress={() => openStremio(links.app)} />
				{/* Never as a TV's QR code: the address holds the token. */}
				{Platform.isTV ? null : <ToolButton label="Stremio web" onPress={() => open('Stremio web', links.web)} />}
			</Wrap>
		</>
	);
}

function EasynewsForm({ onSaved }: { onSaved: () => void }) {
	const [username, setUsername] = useState('');
	const [password, setPassword] = useState('');
	const ready = Boolean(username.trim() && password);
	const submit = () => { if (ready) void castStore.setEasynews({ username: username.trim(), password }).then(onSaved, (caught) => Alert.alert('Could not save the login', reasonOf(caught))); };
	return (
		<>
			<ToolField label="Easynews username" value={username} onChange={setUsername} />
			<ToolField label="Easynews password" value={password} onChange={setPassword} secret onSubmit={submit} />
			<Wrap><ToolButton kind="primary" label="Use this login" disabled={!ready} onPress={submit} /></Wrap>
			<Note>Kept on this device. Easynews checks it when you set up the addon.</Note>
		</>
	);
}
