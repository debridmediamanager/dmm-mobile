import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text } from 'react-native';
import { useApp } from '../AppContext';
import { CAST_SERVICES, castName, castSettings, enrolCast, type CastLogin, type CastService } from '../cast';
import { castLogin, castStore } from '../castStore';
import { http, whileSame } from '../dmmCall';
import { PROVIDERS } from '../model';
import type { RootStackParamList } from '../navigation';
import { approveKodi, approveTv, formatCode, isWholeCode, sharedNames } from '../pairing';
import type { BrowserState } from '../sync';
import { useAppTheme } from '../theme';
import { DMM_ORIGIN } from '../tvLink';
import { webPrefs } from '../webPrefs';
import { CopyRow, Heading, Note, reasonOf, ToolButton, ToolField, ToolPage, Wrap } from './toolParts';

/** `apiKey` is what Kodi gets of the sponsorship: only what `names` listed is ever sent. */
type Shared = { names: string[]; state: BrowserState; logins: [CastService, CastLogin][]; apiKey: string | null; still: () => boolean };

/** DMM web's /tv and /kodi pages: approves the code the other screen shows. Nothing is sent before Link is pressed. */
export function LinkDeviceScreen({ navigation, route }: NativeStackScreenProps<RootStackParamList, 'LinkDevice'>) {
	const { kind } = route.params;
	const theme = useAppTheme();
	const app = useApp();
	const [shared, setShared] = useState<Shared | null>(null);
	const [code, setCode] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [other, setOther] = useState('');
	const [linked, setLinked] = useState<string[] | null>(null);
	const device = kind === 'tv' ? 'TV' : 'Kodi';

	const collect = async (): Promise<Shared> => {
		const still = app.loginScope(...PROVIDERS, 'dmm');
		const logins: [CastService, CastLogin][] = [];
		for (const { id } of CAST_SERVICES) {
			// The demo library's key, and a service that is signed out, have nothing to share.
			const login = await castLogin(id, app).catch(() => null);
			if (login) logins.push([id, login]);
		}
		if (kind === 'kodi') {
			await app.sponsor?.load();
			// Renewed before it is listed, so the list is what goes.
			const apiKey = (await app.sponsor?.token()) ? (app.sponsor?.apiKey ?? null) : null;
			return { names: [...logins.map(([id]) => castName(id)), ...(apiKey ? ['DMM API key'] : [])], state: {}, logins, apiKey, still };
		}
		const state = await app.deviceState();
		return { names: sharedNames(state), state, logins, apiKey: null, still };
	};
	useEffect(() => {
		let active = true;
		void collect().then((next) => active && setShared(next), (caught) => active && setError(reasonOf(caught)));
		return () => { active = false; };
		// Read once per visit.
	}, [kind]);

	const link = async (confirm: boolean) => {
		if (!shared) return;
		setBusy(true);
		setError('');
		try {
			// Read again: the page can have been open since before a login was left.
			const now = await collect();
			setShared(now);
			if (now.names.join() !== shared.names.join()) throw new Error('Your logins changed. Check what will be shared, then link again.');
			const send = whileSame(now.still, http);
			let answer: Awaited<ReturnType<typeof approveTv>>;
			if (kind === 'tv') answer = await approveTv(code, now.state, confirm, send);
			else {
				const sponsorToken = (await app.sponsor?.token()) ?? null;
				const casts: Partial<Record<CastService, string>> = {};
				const failed: string[] = [];
				await webPrefs.load();
				for (const [service, login] of now.logins) {
					try {
						casts[service] = (await castStore.token(service, login)) ?? (await enrolCast(service, login, castSettings(service, webPrefs), sponsorToken));
						await castStore.setToken(service, login, casts[service]!);
					} catch (caught) {
						failed.push(`${castName(service)}: ${reasonOf(caught)}`);
					}
				}
				if (!Object.keys(casts).length && !now.apiKey) throw new Error(failed.join('\n') || 'Nothing to link.');
				answer = await approveKodi(code, casts, now.apiKey, confirm, send);
				if (failed.length) setError(failed.join('\n'));
			}
			if ('otherNetwork' in answer) setOther(answer.otherNetwork);
			else setLinked(answer.linked);
		} catch (caught) {
			setOther('');
			setError(reasonOf(caught));
		} finally {
			setBusy(false);
		}
	};
	// A TV is linked by a debrid login; Easynews, Trakt or a DMM API key alone is not enough for DMM.
	const none = shared && (kind === 'tv' ? !shared.logins.some(([id]) => id !== 'en') : shared.names.length === 0);

	return (
		<ToolPage title={`Link ${kind === 'tv' ? 'a TV' : 'Kodi'}`}>
			{linked ? (
				<>
					<Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: '700' }}>{`${kind === 'tv' ? 'The TV' : 'Kodi'} is linked`}</Text>
					<Note>{`It gets ${linked.join(', ') || 'your settings'} in a few seconds.`}</Note>
					<Wrap><ToolButton label={`Link another ${device}`} onPress={() => { setLinked(null); setCode(''); setOther(''); setError(''); }} /></Wrap>
				</>
			) : !shared ? (error ? null : <ActivityIndicator style={{ marginTop: 16 }} color={theme.accent} />) : none ? (
				<>
					<Note>{kind === 'tv' ? 'Sign in to a debrid service on this device first.' : 'There is no login on this device to share.'}</Note>
					<Wrap><ToolButton kind="primary" label="Open Accounts" onPress={() => navigation.navigate('Main', { screen: 'Accounts' })} /></Wrap>
				</>
			) : (
				<>
					<Text style={{ color: theme.text, fontSize: 15, lineHeight: 21 }}>{`${kind === 'tv' ? 'The TV' : 'Kodi'} will get: ${shared.names.join(', ')}${kind === 'tv' ? ' and your settings' : ''}.`}</Text>
					<Note>{kind === 'tv' ? 'Anyone using that TV can use these. Link only your own.' : `Kodi plays them through DMM Cast, which is set up for each when you link.${shared.apiKey ? ' It also gets your Wanted list.' : ''}`}</Note>
					<ToolField label={`Code on the ${kind === 'tv' ? 'TV' : 'Kodi screen'}`} value={code} onChange={(text) => { if (busy) return; setCode(formatCode(text)); setOther(''); }} placeholder="ABCD-EFGH" />
					{other ? <Note danger>{other}</Note> : null}
					<Wrap><ToolButton kind="primary" label={busy ? 'Linking…' : other ? `It is my ${device}, link it` : `Link ${kind === 'tv' ? 'this TV' : 'Kodi'}`} disabled={busy || !isWholeCode(code)} onPress={() => void link(Boolean(other))} /></Wrap>
				</>
			)}
			{error ? <Note danger>{error}</Note> : null}
			{linked ? null : kind === 'tv' ? <Note>DMM on the TV shows the code when you sign in, or under Accounts.</Note> : (
				<>
					<Heading>Get the Kodi addon</Heading>
					<Note>1. Settings › File manager › Add source:</Note>
					<CopyRow label="Source" value={`${DMM_ORIGIN}/repo/`} />
					<Note>2. Settings › Add-ons › Install from zip file › that source › repository.dmm.</Note>
					<Note>3. Install from repository › DMM › Video add-ons › Debrid Media Manager.</Note>
					<Note>4. Open it and choose Link this Kodi. Its code goes above.</Note>
				</>
			)}
		</ToolPage>
	);
}
