import type { CastService } from './cast';
import type { RootStackParamList } from './navigation';
import { DMM_ORIGIN } from './tvLink';
import type { Source, Stack } from './web/utils/rexCompose';
import { providers } from './web/utils/rexCompose';
import { readSetupHash } from './web/utils/rexComposeLink';
import { HOST_OPTIONS, hostChoiceReason, NEED_OPTIONS, PLAYER_OPTIONS, PLEX_ROUTE_OPTIONS, PREFERENCE_OPTIONS, preferenceChoiceReason, SOURCE_OPTIONS, type SetupAnswers, type SetupSource } from './web/utils/setupQuestionnaire';

/** The steps of DMM web's /choose-your-setup; the recommendation itself is DMM web's own module. */
export type Question = 'player' | 'plexRoute' | 'sources' | 'host' | 'preference' | 'needs';
export const NO_ANSWERS: SetupAnswers = { player: 'unsure', sources: [], host: 'none', preference: 'unsure', needs: [] };
export const QUESTIONS: Record<Question, string> = {
	player: 'Where do you want to watch?',
	plexRoute: 'How should Plex get the library?',
	sources: 'What do you already have?',
	host: 'Can a machine stay on while you watch?',
	preference: 'How do you want to choose titles?',
	needs: 'Anything else that matters?',
};
export const questionsFor = (answers: SetupAnswers): Question[] => ['player', ...(answers.player === 'plex' ? (['plexRoute'] as const) : []), 'sources', 'host', 'preference', 'needs'];

export interface QuestionOption {
	value: string;
	label: string;
	description?: string;
	selected: boolean;
	/** Why it cannot be chosen with the answers so far. */
	ruledOut?: string;
}
/** `hostAnswered`: the host starts unanswered, though the answers hold one. */
export function optionsFor(question: Question, answers: SetupAnswers, hostAnswered: boolean): QuestionOption[] {
	switch (question) {
		case 'player': return PLAYER_OPTIONS.map((option) => ({ ...option, selected: answers.player === option.value }));
		case 'plexRoute': return PLEX_ROUTE_OPTIONS.map((option) => ({ ...option, selected: answers.plexRoute === option.value }));
		case 'sources': return SOURCE_OPTIONS.map((option) => ({ ...option, selected: answers.sources.includes(option.value) }));
		case 'host': return HOST_OPTIONS.map((option) => ({ ...option, selected: hostAnswered && answers.host === option.value, ruledOut: hostChoiceReason(answers, option.value) }));
		case 'preference': return PREFERENCE_OPTIONS.map((option) => ({ ...option, selected: answers.preference === option.value, ruledOut: preferenceChoiceReason(answers, option.value) }));
		case 'needs': return NEED_OPTIONS.map(({ value, label }) => ({ value, label, selected: answers.needs.includes(value) }));
	}
}
/** "None of these" and a source exclude each other. */
function toggleSource(sources: SetupSource[], source: SetupSource): SetupSource[] {
	if (sources.includes(source)) return sources.filter((current) => current !== source);
	return source === 'none' ? ['none'] : [...sources.filter((current) => current !== 'none'), source];
}
export function choose(question: Question, answers: SetupAnswers, value: string): SetupAnswers {
	if (question === 'sources') return { ...answers, sources: toggleSource(answers.sources, value as SetupSource) };
	if (question === 'needs') {
		const need = value as SetupAnswers['needs'][number];
		return { ...answers, needs: answers.needs.includes(need) ? answers.needs.filter((current) => current !== need) : [...answers.needs, need] };
	}
	return { ...answers, [question]: value } as SetupAnswers;
}
export const isAnswered = (question: Question, answers: SetupAnswers, hostAnswered: boolean): boolean =>
	question === 'sources' ? answers.sources.length > 0 : question === 'host' ? hostAnswered : question === 'plexRoute' ? Boolean(answers.plexRoute) : true;

/** Leaving a question: drops what the new answers rule out, and says so. */
export function settle(question: Question, answers: SetupAnswers, hostAnswered: boolean): { answers: SetupAnswers; hostAnswered: boolean; notice: string | null } {
	let next = answers;
	let answered = hostAnswered;
	let notice: string | null = null;
	if (question !== 'host' && next.host === 'android' && hostChoiceReason(next, 'android')) {
		next = { ...next, host: 'none' };
		answered = false;
	}
	if ((question === 'sources' || question === 'host') && next.preference === 'arr') {
		// The host is asked after the sources: until it is, only the sources can rule the workflow out.
		const reason = preferenceChoiceReason(question === 'sources' ? { host: 'existing', sources: next.sources } : next, 'arr');
		if (reason) {
			next = { ...next, preference: 'unsure' };
			notice = `Automation with Sonarr/Radarr was reset to “I am not sure yet”. ${reason}`;
		}
	}
	return { answers: next, hostAnswered: answered, notice };
}
export const answerText = (question: Question, answers: SetupAnswers): string =>
	optionsFor(question, answers, true).filter(({ selected }) => selected).map(({ label }) => label).join(', ') || (question === 'needs' ? 'No extra needs' : 'Not selected');

type Screens = { [Name in keyof RootStackParamList]: { screen: Name; params: RootStackParamList[Name] } }[keyof RootStackParamList];
const CAST_PAGES: Record<string, CastService> = { '/stremio': 'rd', '/stremio-alldebrid': 'ad', '/stremio-torbox': 'tb', '/stremio-premiumize': 'pm', '/stremio-offcloud': 'oc', '/stremio-debridlink': 'dl', '/stremio-easynews': 'en' };
export const APPS = ['torznab', 'newznab', 'sabnzbd', 'jellyfin', 'emby', 'mcp'] as const;
export type ConnectApp = (typeof APPS)[number];

/** Where a recommendation's link leads: the app's own screen where it has one, else DMM's page. */
export function openTarget(href: string): Screens | { url: string } {
	const cast = CAST_PAGES[href];
	if (cast) return { screen: 'Cast', params: { service: cast } };
	const app = APPS.find((name) => href === `/${name}`);
	if (app) return { screen: 'ConnectApps', params: { app } };
	if (href === '/kodi') return { screen: 'LinkDevice', params: { kind: 'kodi' } };
	if (href === '/rex-zurg') return { screen: 'ComposeSetup', params: undefined };
	return { url: href.startsWith('/') ? `${DMM_ORIGIN}${href}` : href };
}

export const presetSources = (sources: Stack['sources']): Stack['sources'] => Object.fromEntries((['rd', 'ad', 'tb', 'usenet'] as const).map((id) => [id, sources[id] ?? providers[id].port]));
/** Wanted titles are fetched by one of the chosen sources, or by none. */
export const withSources = (stack: Stack, sources: Stack['sources']): Stack => ({ ...stack, sources, wanted: stack.wanted && sources[stack.wanted] !== undefined ? stack.wanted : '' });
export function toggleStackSource(stack: Stack, id: Source): Stack {
	const { [id]: port, ...rest } = stack.sources;
	return withSources(stack, port === undefined ? { ...rest, [id]: providers[id].port } : rest);
}

/** The settings in a setup link of DMM web's /rex-zurg, whichever DMM made it; null for anything else. */
export function stackFromLink(link: string): Stack | null {
	const at = link.indexOf('#setup=');
	return at < 0 ? null : (readSetupHash(link.slice(at).trim())?.stack ?? null);
}
