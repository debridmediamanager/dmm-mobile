import { describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
import { answerText, choose, isAnswered, NO_ANSWERS, openTarget, optionsFor, presetSources, questionsFor, settle, stackFromLink, toggleStackSource, withSources } from './setup';
import { rexZurgScripts } from './web/rexZurgScripts';
import { initialForm, setupHash } from './web/utils/rexComposeLink';
import { initialStack, projectFiles, projectZip } from './web/utils/rexCompose';
import { recommendSetup, SOURCE_OPTIONS, type SetupAnswers } from './web/utils/setupQuestionnaire';

describe('choosing a setup', () => {
	it('asks how Plex gets its library only for Plex', () => {
		expect(questionsFor(NO_ANSWERS)).not.toContain('plexRoute');
		expect(questionsFor({ ...NO_ANSWERS, player: 'plex' })[1]).toBe('plexRoute');
	});

	it('keeps "none" apart from every source', () => {
		let answers = choose('sources', NO_ANSWERS, 'real-debrid');
		answers = choose('sources', answers, 'torbox');
		expect(answers.sources).toEqual(['real-debrid', 'torbox']);
		answers = choose('sources', answers, 'none');
		expect(answers.sources).toEqual(['none']);
		expect(choose('sources', answers, 'torbox').sources).toEqual(['torbox']);
		expect(choose('sources', answers, 'none').sources).toEqual([]);
	});

	it('needs a source, a host and the Plex route, and nothing else', () => {
		const open = (Object.keys({ player: 0, plexRoute: 0, sources: 0, host: 0, preference: 0, needs: 0 }) as Parameters<typeof isAnswered>[0][]).filter((question) => !isAnswered(question, NO_ANSWERS, false));
		expect(open).toEqual(['plexRoute', 'sources', 'host']);
		expect(optionsFor('host', NO_ANSWERS, false).some(({ selected }) => selected)).toBe(false);
	});

	it('drops an answer that a later one rules out, and says why', () => {
		const arr: SetupAnswers = { ...NO_ANSWERS, player: 'plex', plexRoute: 'existing-server', sources: ['real-debrid'], host: 'existing', preference: 'arr' };
		expect(settle('host', arr, true)).toEqual({ answers: arr, hostAnswered: true, notice: null });
		const left = settle('host', { ...arr, host: 'none' }, true);
		expect(left.answers.preference).toBe('unsure');
		expect(left.notice).toContain('reset to “I am not sure yet”');
		expect(settle('sources', { ...arr, sources: ['none'] }, true).answers.preference).toBe('unsure');
		expect(settle('player', { ...arr, host: 'android' }, true)).toMatchObject({ answers: { host: 'none' }, hostAnswered: false });
	});

	it('opens every link a recommendation can give, never a payment page', () => {
		const targets = new Set<string>();
		for (const player of ['stremio', 'kodi', 'plex', 'jellyfin', 'emby', 'webdav', 'external', 'unsure'] as const)
			for (const { value } of SOURCE_OPTIONS)
				for (const host of ['none', 'existing', 'android'] as const) {
					const result = recommendSetup({ ...NO_ANSWERS, player, plexRoute: 'either', sources: [value], host });
					for (const { href } of [...result.setupLinks, ...result.alternatives.flatMap(({ links }) => links), ...result.sourceCoverage.flatMap(({ setupLinks }) => setupLinks)]) {
						const target = openTarget(href);
						targets.add('screen' in target ? `${target.screen} ${JSON.stringify(target.params ?? '')}` : target.url);
					}
				}
		const urls = [...targets].filter((target) => target.startsWith('http'));
		expect(urls.every((url) => /^https:\/\/([a-z-]+\.)*[a-z-]+\.[a-z]+\//.test(url))).toBe(true);
		expect(urls.filter((url) => /gatekeeper|patreon|sponsors|paypal/.test(url))).toEqual([]);
		expect([...targets]).toEqual(expect.arrayContaining(['Cast {"service":"tb"}', 'LinkDevice {"kind":"kodi"}', 'ConnectApps {"app":"jellyfin"}']));
	});

	it('says what was answered', () => {
		expect(answerText('sources', { ...NO_ANSWERS, sources: ['real-debrid', 'torbox'] })).toBe('Real-Debrid, TorBox');
		expect(answerText('needs', NO_ANSWERS)).toBe('No extra needs');
	});
});

describe('the Compose project', () => {
	it('clears Wanted with the source that fetched it, and keeps typed ports', () => {
		const stack = { ...initialStack, sources: { rd: '1234', pm: '9995' }, wanted: 'pm' as const };
		expect(toggleStackSource(stack, 'pm')).toMatchObject({ sources: { rd: '1234' }, wanted: '' });
		expect(toggleStackSource(stack, 'oc').sources.oc).toBe('9993');
		expect(withSources(stack, presetSources(stack.sources))).toMatchObject({ sources: { rd: '1234', ad: '9998', tb: '9997', usenet: '9996' }, wanted: '' });
	});

	it('opens a setup link, and nothing else', () => {
		const stack = { ...initialStack, version: '2.x' as const, lan: '192.168.1.20', sources: { rd: '1234', tb: '' } };
		expect(stackFromLink(` https://debridmediamanager.com/rex-zurg${setupHash({ ...initialForm, stack })}\n`)).toEqual(stack);
		for (const other of ['', 'https://debridmediamanager.com/rex-zurg', 'https://debridmediamanager.com/rex-zurg#setup=2&version=2.x', 'https://debridmediamanager.com/rex-zurg#setup=1&version=9']) expect(stackFromLink(other)).toBeNull();
	});

	it('packs the files with the vendored scripts', () => {
		const { setup, webdav, plex } = rexZurgScripts;
		for (const version of ['2.x', '1.x-rex', '1.x-plex'] as const) {
			const files = projectFiles({ ...initialStack, version, lan: '192.168.1.20' }, { setup, webdavSetup: webdav, plexSetup: plex });
			expect(files['compose.yaml']).toContain('services:');
			expect(files['setup.py'].length).toBeGreaterThan(500);
			expect([...projectZip(files, 'x').slice(0, 2)]).toEqual([0x50, 0x4b]);
		}
	});
});
