import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text } from 'react-native';
import { useApp } from '../AppContext';
import { addRuns, RUN_BUSY } from '../addRuns';
import { callDmm } from '../dmmCall';
import { errorText } from '../offline';
import { PROVIDER_META, PROVIDERS } from '../model';
import { searchToken } from '../searchToken';
import { describePlan, planSeasons, runSeasonPlan, type AskSeasons, type SeasonPlan, type ShowSeasons } from '../seasonAdder';
import { hasCache, type CachedProvider } from '../releaseView';
import { useAppTheme } from '../theme';
import { webPrefs } from '../webPrefs';
import { Sheet, SmallButton } from './dmmParts';
import { useCachedAdd } from './useCachedAdd';

/** DMM web's "All seasons": says what it would add to one service, then adds it, here and with the screen on. */
export function SeasonAdderSheet({ show, onClose }: { show: ShowSeasons; onClose: () => void }) {
	const theme = useAppTheme();
	const { loginScope, searchLogins, snapshot } = useApp();
	const addCached = useCachedAdd(show.imdbId);
	const [plan, setPlan] = useState<SeasonPlan | null>(null);
	const [status, setStatus] = useState('');
	const [phase, setPhase] = useState<'pick' | 'planning' | 'ready' | 'running' | 'done'>('pick');
	const stop = useRef<AbortController | null>(null);
	useEffect(() => () => stop.current?.abort(), []);
	const providers = PROVIDERS.filter(hasCache).filter((provider) => snapshot.connected[provider]);

	const ask: AskSeasons = async (seasons, mode) => {
		const [key, solution] = await searchToken.get();
		const body = await callDmm(`/api/torrents/tv-seasons?imdbId=${show.imdbId}&seasons=${seasons.join(',')}&mode=${mode}&maxSize=${webPrefs.get('episodeMaxSize')}&dmmProblemKey=${encodeURIComponent(key)}&solution=${encodeURIComponent(solution)}`);
		return body.seasons ?? [];
	};
	const prepare = async (provider: CachedProvider) => {
		setPhase('planning');
		try {
			const made = await planSeasons(show, provider, snapshot.items, await searchLogins.keys(), ask);
			setPlan(made);
			setStatus(describePlan(made) || 'DMM knows no seasons of this show.');
			setPhase('ready');
		} catch (caught) {
			setStatus(errorText(caught));
			setPhase('pick');
		}
	};
	const start = async (made: SeasonPlan) => {
		if (addRuns.busy(made.provider)) return setStatus(RUN_BUSY);
		const own = (stop.current = new AbortController());
		const adding = { signal: own.signal, still: loginScope(made.provider) };
		setPhase('running');
		try {
			const run = await addRuns.only(made.provider, () => runSeasonPlan(made, (hash) => addCached(made.provider, hash, true, adding), (season) => setStatus(`Adding season ${season}…${made.provider === 'rd' ? ' Real-Debrid takes about one add a minute.' : ''}`), own.signal));
			setStatus([
				`${run.added} ${run.added === 1 ? 'release' : 'releases'} added.`,
				run.missing.length ? `Not complete: season ${run.missing.join(', ')}.` : 'Every season is there.',
				run.refused ? `${PROVIDER_META[made.provider].label} stopped taking adds. Try again in a while.` : '',
			].filter(Boolean).join('\n'));
		} catch (caught) {
			setStatus(errorText(caught));
		}
		setPhase('done');
	};
	const close = () => {
		stop.current?.abort();
		onClose();
	};

	return (
		<Sheet title="Add missing seasons" detail={show.title} onClose={close}>
			{status ? <Text accessibilityLiveRegion="polite" style={{ color: theme.text, fontSize: 14.5, lineHeight: 21 }}>{status}</Text> : null}
			{phase === 'planning' || phase === 'running' ? <ActivityIndicator color={theme.accent} /> : null}
			{phase === 'pick' ? providers.map((provider) => <SmallButton key={provider} label={PROVIDER_META[provider].label} accessibilityLabel={`Add to ${PROVIDER_META[provider].label}`} onPress={() => void prepare(provider)} />) : null}
			{phase === 'pick' && !providers.length ? <Text style={{ color: theme.muted, fontSize: 14 }}>Connect a provider in Accounts first.</Text> : null}
			{phase === 'ready' && plan?.summary.totalAddCount ? <SmallButton label={`Add ${plan.summary.totalAddCount} to ${PROVIDER_META[plan.provider].label}`} onPress={() => void start(plan)} /> : null}
			{phase === 'running' ? <SmallButton label="Stop" onPress={() => { stop.current?.abort(); setStatus('Stopping after this add…'); }} /> : null}
		</Sheet>
	);
}
