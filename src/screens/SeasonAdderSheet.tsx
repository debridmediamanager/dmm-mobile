import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text } from 'react-native';
import { useApp } from '../AppContext';
import { errorText } from '../dmmCall';
import { PROVIDER_META, PROVIDERS, type ProviderId } from '../model';
import { ProviderApiError } from '../providerApi';
import { searchToken } from '../searchToken';
import { describePlan, planSeasons, runSeasonPlan, type AddOutcome, type AskSeasons, type SeasonPlan, type ShowSeasons } from '../seasonAdder';
import { useAppTheme } from '../theme';
import { callDmm } from '../dmmCall';
import { webPrefs } from '../webPrefs';
import { Sheet, SmallButton } from './dmmParts';

/** How long an add may take to show as ready before it counts as not cached. */
const READY_WITHIN_MS = 12_000;

/** DMM web's "All seasons": says what it would add to one service, then adds it, here and with the screen on. */
export function SeasonAdderSheet({ show, onClose }: { show: ShowSeasons; onClose: () => void }) {
	const theme = useAppTheme();
	const { add, addMany, remove, searchLogins, snapshot } = useApp();
	const [plan, setPlan] = useState<SeasonPlan | null>(null);
	const [status, setStatus] = useState('');
	const [phase, setPhase] = useState<'pick' | 'planning' | 'ready' | 'running' | 'done'>('pick');
	const items = useRef(snapshot.items);
	items.current = snapshot.items;
	const stop = useRef(false);
	useEffect(() => () => {
		stop.current = true;
	}, []);
	const providers = PROVIDERS.filter((provider) => snapshot.connected[provider]);

	const ask: AskSeasons = async (seasons, mode) => {
		const [key, solution] = await searchToken.get();
		const body = await callDmm(`/api/torrents/tv-seasons?imdbId=${show.imdbId}&seasons=${seasons.join(',')}&mode=${mode}&maxSize=${webPrefs.get('episodeMaxSize')}&dmmProblemKey=${encodeURIComponent(key)}&solution=${encodeURIComponent(solution)}`);
		return body.seasons ?? [];
	};
	const prepare = async (provider: ProviderId) => {
		setPhase('planning');
		try {
			const made = await planSeasons(show, provider, items.current, await searchLogins.keys(), ask);
			setPlan(made);
			setStatus(describePlan(made) || 'DMM knows no seasons of this show.');
			setPhase('ready');
		} catch (caught) {
			setStatus(errorText(caught));
			setPhase('pick');
		}
	};
	const find = (provider: ProviderId, hash: string) => items.current.find((item) => item.provider === provider && item.hash.toLowerCase() === hash.toLowerCase());
	/** Adds one release and keeps it only when it is ready at once: nothing is left downloading. */
	const addCached = (provider: ProviderId) => async (hash: string): Promise<AddOutcome> => {
		if (find(provider, hash)) return 'added';
		try {
			if (provider === 'tb' || provider === 'ad') {
				const { failed } = await addMany(provider, [{ kind: 'hash', hash }], { cachedOnly: true });
				if (failed.length) return 'uncached';
			} else await add(provider, hash);
		} catch (caught) {
			return provider === 'rd' && caught instanceof ProviderApiError && caught.status === 451 ? 'paused' : 'uncached';
		}
		for (const until = Date.now() + READY_WITHIN_MS; Date.now() < until; await new Promise((resolve) => setTimeout(resolve, 400))) if (find(provider, hash)?.status === 'finished') return 'added';
		const left = find(provider, hash);
		if (left) await remove(provider, left.id).catch(() => undefined);
		return 'uncached';
	};
	const start = async (made: SeasonPlan) => {
		stop.current = false;
		setPhase('running');
		const run = await runSeasonPlan(made, addCached(made.provider), (season) => setStatus(`Adding season ${season}…${made.provider === 'rd' ? ' Real-Debrid takes about one add a minute.' : ''}`), () => stop.current);
		setStatus([
			`${run.added} ${run.added === 1 ? 'release' : 'releases'} added.`,
			run.missing.length ? `Not complete: season ${run.missing.join(', ')}.` : 'Every season is there.',
			run.refused ? 'Real-Debrid stopped taking adds. Try again in a while.' : '',
		].filter(Boolean).join('\n'));
		setPhase('done');
	};
	const close = () => {
		stop.current = true;
		onClose();
	};

	return (
		<Sheet title="Add missing seasons" detail={show.title} onClose={close}>
			{status ? <Text accessibilityLiveRegion="polite" style={{ color: theme.text, fontSize: 14.5, lineHeight: 21 }}>{status}</Text> : null}
			{phase === 'planning' || phase === 'running' ? <ActivityIndicator color={theme.accent} /> : null}
			{phase === 'pick' ? providers.map((provider) => <SmallButton key={provider} label={PROVIDER_META[provider].label} accessibilityLabel={`Add to ${PROVIDER_META[provider].label}`} onPress={() => void prepare(provider)} />) : null}
			{phase === 'pick' && !providers.length ? <Text style={{ color: theme.muted, fontSize: 14 }}>Connect a provider in Accounts first.</Text> : null}
			{phase === 'ready' && plan?.summary.totalAddCount ? <SmallButton label={`Add ${plan.summary.totalAddCount} to ${PROVIDER_META[plan.provider].label}`} onPress={() => void start(plan)} /> : null}
			{phase === 'running' ? <SmallButton label="Stop" onPress={() => { stop.current = true; setStatus('Stopping after this add…'); }} /> : null}
		</Sheet>
	);
}
