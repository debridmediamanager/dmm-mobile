import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useMemo, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import type { RootStackParamList } from '../navigation';
import { answerText, choose, isAnswered, NO_ANSWERS, openTarget, optionsFor, QUESTIONS, questionsFor, settle, type Question, type QuestionOption } from '../setup';
import { useAppTheme } from '../theme';
import { DMM_ORIGIN } from '../tvLink';
import { ActionSheet, DropdownChip, FilterButton, Icon, Pressable, styles } from '../ui';
import { deviceSetups, recommendSetup, SETUP_GUIDE_URL, WATCH_DEVICES, WATCH_GOALS, type SetupLink, type WatchDevice, type WatchGoal } from '../web/utils/setupQuestionnaire';
import { Heading, Note, ToolButton, ToolPage, useOpenLink, Wrap } from './toolParts';

type Navigation = NativeStackScreenProps<RootStackParamList, 'ChooseSetup'>['navigation'];

/** DMM web's /choose-your-setup. */
export function ChooseSetupScreen({ navigation }: { navigation: Navigation }) {
	const theme = useAppTheme();
	const [answers, setAnswers] = useState(NO_ANSWERS);
	const [hostAnswered, setHostAnswered] = useState(false);
	const [at, setAt] = useState(0);
	const [editing, setEditing] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const questions = questionsFor(answers);
	const question = questions[at] as Question | undefined;

	const pick = (value: string) => {
		if (!question) return;
		if (question === 'host') setHostAnswered(true);
		if (question === 'preference') setNotice(null);
		setAnswers(choose(question, answers, value));
	};
	const next = () => {
		if (!question) return;
		const settled = settle(question, answers, hostAnswered);
		setAnswers(settled.answers);
		setHostAnswered(settled.hostAnswered);
		if (settled.notice) setNotice(settled.notice);
		const left = questionsFor(settled.answers);
		const open = left.findIndex((entry) => !isAnswered(entry, settled.answers, settled.hostAnswered));
		// An edited answer goes back to the result, by way of any question it opened again.
		setAt(editing ? (open < 0 ? left.length : open) : at + 1);
	};
	const reset = () => { setEditing(false); setAnswers(NO_ANSWERS); setHostAnswered(false); setNotice(null); setAt(0); };

	if (!question) return (
		<ToolPage title="Choose your setup">
			{notice ? <Note>{notice}</Note> : null}
			<Result answers={answers} navigation={navigation} />
			<View style={styles.rowBetween}><Heading>Your answers</Heading><ToolButton label="Start over" onPress={reset} /></View>
			{questions.map((entry, index) => (
				<Pressable key={entry} accessibilityRole="button" accessibilityLabel={`Edit: ${QUESTIONS[entry]}`} onPress={() => { setEditing(true); setAt(index); }} style={[styles.row, { minHeight: 44, borderBottomWidth: 1, borderBottomColor: theme.border }]}>
					<View style={{ flex: 1, paddingVertical: 6 }}><Note>{QUESTIONS[entry]}</Note><Text style={{ color: theme.text, fontSize: 14.5 }}>{answerText(entry, answers)}</Text></View>
					<Icon name="pencil-outline" size={18} color={theme.accent} />
				</Pressable>
			))}
		</ToolPage>
	);
	return (
		<ToolPage title="Choose your setup">
			{at === 0 ? <ByDevice navigation={navigation} /> : null}
			<Note>{`${at + 1} of ${questions.length}${question === 'sources' || question === 'needs' ? ' · choose any' : ''}`}</Note>
			<Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: '700' }}>{QUESTIONS[question]}</Text>
			{notice ? <Note danger>{notice}</Note> : null}
			{optionsFor(question, answers, hostAnswered).map((option) => <Option key={option.value} option={option} many={question === 'sources' || question === 'needs'} onPress={() => pick(option.value)} />)}
			<Wrap>
				{at > 0 && !editing ? <ToolButton label="Previous" onPress={() => setAt(at - 1)} /> : null}
				<ToolButton kind="primary" label={editing || at === questions.length - 1 ? 'Show my setup' : 'Next'} disabled={!isAnswered(question, answers, hostAnswered)} onPress={next} />
			</Wrap>
		</ToolPage>
	);
}

function Option({ option: { label, description, selected, ruledOut }, many, onPress }: { option: QuestionOption; many: boolean; onPress: () => void }) {
	const theme = useAppTheme();
	const icon = many ? (selected ? 'checkbox-marked' : 'checkbox-blank-outline') : selected ? 'radiobox-marked' : 'radiobox-blank';
	return (
		<Pressable accessibilityRole={many ? 'checkbox' : 'radio'} accessibilityState={{ checked: selected, disabled: Boolean(ruledOut) }} accessibilityLabel={label} disabled={Boolean(ruledOut)} onPress={onPress} style={[styles.row, { gap: 10, borderWidth: 1, borderRadius: 10, borderColor: selected ? theme.accent : theme.border, backgroundColor: theme.surface, paddingHorizontal: 12, paddingVertical: 8, minHeight: 44, opacity: ruledOut ? 0.6 : 1 }]}>
			<Icon name={icon} size={20} color={selected ? theme.accent : theme.muted} />
			<View style={{ flex: 1 }}>
				<Text style={{ color: theme.text, fontSize: 15, fontWeight: '600' }}>{label}</Text>
				{ruledOut || description ? <Note>{ruledOut ?? description}</Note> : null}
			</View>
		</Pressable>
	);
}

function Links({ links, navigation }: { links: readonly SetupLink[]; navigation: Navigation }) {
	const open = useOpenLink();
	const go = ({ label, href }: SetupLink) => {
		const target = openTarget(href);
		if ('url' in target) open(label, target.url);
		// A TV cannot save the generator's files; a phone it is scanned with can.
		else if (target.screen === 'ComposeSetup' && Platform.isTV) open(label, `${DMM_ORIGIN}${href}`);
		else (navigation.navigate as (screen: string, params?: object) => void)(target.screen, target.params);
	};
	return links.length ? <Wrap>{links.map((link) => <ToolButton key={`${link.label} ${link.href}`} label={link.label} onPress={() => go(link)} />)}</Wrap> : null;
}

function List({ title, items }: { title: string; items: readonly string[] }) {
	const theme = useAppTheme();
	return items.length ? (
		<View style={{ gap: 4 }}>
			<Text accessibilityRole="header" style={{ color: theme.text, fontSize: 15, fontWeight: '700', marginTop: 6 }}>{title}</Text>
			{items.map((item) => <Text key={item} style={{ color: theme.text, fontSize: 14, lineHeight: 20 }}>{`• ${item}`}</Text>)}
		</View>
	) : null;
}

function Result({ answers, navigation }: { answers: typeof NO_ANSWERS; navigation: Navigation }) {
	const theme = useAppTheme();
	const [more, setMore] = useState(false);
	const result = useMemo(() => recommendSetup(answers), [answers]);
	const links = [...result.setupLinks, ...(result.setupLinks.some(({ href }) => href.endsWith('/rex/with-zurg/')) ? [{ label: 'Docker Compose for rex + zurg', href: '/rex-zurg' }] : [])];
	return (
		<>
			<Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: '700' }}>{result.primaryRoute.title}</Text>
			<Text style={{ color: theme.text, fontSize: 14.5, lineHeight: 21 }}>{result.primaryRoute.summary}</Text>
			{result.conflicts.map((text) => <Note key={text} danger>{text}</Note>)}
			<Links links={links} navigation={navigation} />
			<List title="You need" items={result.prerequisites} />
			<List title="Limits" items={result.limits} />
			<List title="Your sources" items={result.sourceCoverage.map(({ label, integration, requirements }) => [`${label}: ${integration}`, ...requirements.filter((entry) => !result.prerequisites.includes(entry))].join('. '))} />
			{result.sourceCoverage.map(({ source, setupLinks }) => <Links key={source} links={setupLinks.filter(({ href }) => !links.some((link) => link.href === href))} navigation={navigation} />)}
			<List title="Your other needs" items={result.optionalNeeds} />
			<Wrap><FilterButton label={more ? 'Less' : 'Why this, and alternatives'} active={more} onPress={() => setMore(!more)} /></Wrap>
			{more ? (
				<>
					<List title="Why it matches" items={result.whyMatched} />
					<List title="Parts" items={result.components} />
					<List title="About your sources" items={result.sourceNotes} />
					{result.alternatives.map(({ title, detail, links: others }) => (
						<View key={title} style={{ gap: 6 }}>
							<Text style={{ color: theme.text, fontSize: 15, fontWeight: '700', marginTop: 6 }}>{title}</Text>
							<Text style={{ color: theme.text, fontSize: 14, lineHeight: 20 }}>{detail}</Text>
							<Links links={others} navigation={navigation} />
						</View>
					))}
					<Links links={[{ label: 'The whole guide', href: SETUP_GUIDE_URL }]} navigation={navigation} />
				</>
			) : null}
		</>
	);
}

/** The short way in: a screen and what it is for. */
function ByDevice({ navigation }: { navigation: Navigation }) {
	const theme = useAppTheme();
	const [device, setDevice] = useState<WatchDevice | null>(null);
	const [goal, setGoal] = useState<WatchGoal>('Play here');
	const [picking, setPicking] = useState(false);
	return (
		<>
			<Wrap>
				<DropdownChip label={device ?? 'Start from a device'} active={Boolean(device)} onPress={() => setPicking(true)} />
				{device ? WATCH_GOALS.map((entry) => <FilterButton key={entry} label={entry} active={entry === goal} onPress={() => setGoal(entry)} />) : null}
			</Wrap>
			{device ? deviceSetups(device, goal).map(({ title, client, host, requirements, next }) => (
				<View key={title} style={[styles.accountCard, { marginHorizontal: 0, marginVertical: 0, padding: 12, gap: 6, backgroundColor: theme.surface, borderColor: theme.border }]}>
					<Text style={{ color: theme.text, fontSize: 15, fontWeight: '700' }}>{title}</Text>
					{[client, host, requirements].map((text) => <Text key={text} style={{ color: theme.text, fontSize: 13.5, lineHeight: 19 }}>{text}</Text>)}
					<Links links={[next]} navigation={navigation} />
				</View>
			)) : null}
			{picking ? <ActionSheet title="Where do you watch?" actions={[{ label: 'Answer the questions instead', checked: !device, onPress: () => setDevice(null) }, ...WATCH_DEVICES.map((entry) => ({ label: entry, checked: entry === device, onPress: () => setDevice(entry) }))]} onClose={() => setPicking(false)} /> : null}
		</>
	);
}
