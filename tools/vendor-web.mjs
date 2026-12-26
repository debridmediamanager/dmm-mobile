// Copies DMM web's own pure modules (filters, ranking, naming) into src/web, with their tests, so the app judges
// releases exactly as DMM web does. Run: node tools/vendor-web.mjs ../dmm   (a clean checkout of dmm's main)
// Never edit src/web by hand, stubs apart: change dmm, then run this again. To add a module, add it to MODULES.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const MODULES = [
	'utils/quickSearch', 'utils/bestMatch', 'utils/results', 'utils/usenetMerge', 'utils/subtitleCoverage', 'utils/releaseTokens', 'utils/resolutionTokens',
	'utils/tvEpisodes', 'utils/seasonFilter', 'utils/yearFilter', 'utils/mergeSearchResults', 'utils/tbHeldElsewhere', 'utils/seasonPacks', 'utils/trackLanguageOptions',
	'utils/hashlistGrouping', 'utils/contentRequest', 'utils/wantedProgress', 'utils/nzbSanitize', 'services/putio', 'utils/putioRow',
	'utils/searchAvailability', 'utils/subtitleLanguageCache', 'utils/trackerStats', 'utils/seasonPaging', 'utils/searchNotice', 'utils/rdFilenameFilter', 'utils/originalAudio', 'utils/availabilityTokens', 'utils/episodeUtils', 'utils/reporterId', 'utils/nzbName', 'hooks/useExternalSources',
	'utils/transferPhase', 'utils/transfers', 'utils/wantedUnread', 'utils/timeAgo', 'utils/zipEntry', 'utils/movieReleaseDates', 'utils/infoMeta',
	'utils/setupQuestionnaire', 'utils/rexCompose', 'utils/rexComposeLink', 'utils/sponsorProviders', 'utils/stremioLinks', 'services/sabnzbdProxy', 'services/rateLimit/configs',
	'utils/hashlistSource', 'utils/mediaType', 'utils/score', 'utils/uniqueByHash',
	'services/books/archive', 'services/books/locate', 'services/books/rar', 'services/books/bookSpan', 'services/books/audiobookMagnet', 'services/books/doi',
	'components/music/player/queue', 'components/music/routes',
	'utils/torboxPlan',
];
/** Tests worth carrying: those that need only the modules here and their fixtures. */
const TESTS = ['utils/releaseTokens', 'utils/resolutionTokens', 'utils/bestMatch', 'utils/quickSearch', 'utils/usenetMerge', 'utils/subtitleCoverage', 'utils/putioRow', 'utils/rexComposeLink', 'components/music/player/queue', 'utils/torboxPlan'];
/** The helpers a rex + zurg Compose project carries, read as text by DMM's /rex-zurg. */
const SCRIPTS = ['setup', 'plex', 'webdav'];
/** Written by hand for the app in src/webStubs: these reach the network, the DOM or web-only packages. */
const STUBS = [
	'services/allDebrid', 'services/easynews', 'services/nzb2rd', 'services/torbox', 'services/premiumize', 'services/offcloud',
	'utils/token', 'utils/fetchWithRetry', 'utils/toastOptions', 'react-hot-toast',
	'services/books/catalog', 'utils/siteMeta', 'utils/musicRows', 'pages/api/music/library',
];
/** Modules that call DMM by path: their fetch becomes the app's, which knows the server (src/webStubs/dmmFetch.ts). */
const FETCHES = ['utils/availability.ts'];
/** What Hermes, the app's JavaScript engine, lacks: [the web's words, the app's, its import]. */
const SWAP = {
	'utils/trackLanguageOptions.ts': ["new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })", 'languageNames', "import { languageNames } from '@/webStubs/languageNames';"],
};
/** Web markup inside otherwise shared modules: these exports, and imports only they use, are left out. */
const CUT = {
	'utils/results.tsx': { exports: ['torrentPrefix', 'btnIcon', 'btnLabel'], imports: ['lucide-react', '@/utils/providerColors'] },
	// The addons' list and how their answers read; src/releaseSources.ts asks them.
	'hooks/useExternalSources.ts': { from: "/** The key MediaFusion's URLs carry", imports: ['@/utils/browserStorage', '@/utils/token', 'axios', 'react'] },
	'utils/transferPhase.ts': { exports: ['toastRdUnderway'], imports: ['react-hot-toast'] },
	// The browser's own job lists: src/transfers.ts keeps the app's.
	'utils/transfers.ts': { exports: ['ORIGIN_STYLES', 'toEntries', 'isTerminal'], imports: ['@/utils/providerColors', './debridUploader', './nzb2rd'] },
};

const web = process.argv[2];
if (!web || !existsSync(join(web, 'src/utils/quickSearch.ts'))) throw new Error('Pass the path of a dmm checkout');
const from = join(web, 'src');
const out = 'src/web';
rmSync(out, { recursive: true, force: true });
const find = (id) => [`${id}.ts`, `${id}.tsx`, id].find((file) => /\.\w+$/.test(file) && existsSync(join(from, file)));
const cut = (text, pattern, name) => {
	if (!pattern.test(text)) throw new Error(`Nothing to cut for ${name}`);
	return text.replace(pattern, '');
};
const done = new Set();
const todo = [...MODULES.map(find), ...TESTS.map((id) => find(`${id}.test`))];
while (todo.length) {
	const file = todo.pop();
	if (!file) throw new Error('A listed module no longer exists in dmm');
	if (done.has(file)) continue;
	done.add(file);
	let text = readFileSync(join(from, file), 'utf8');
	if (/\.tsx?$/.test(file)) {
		for (const name of CUT[file]?.imports ?? []) text = cut(text, new RegExp(`^import [^;]*'${name}';\n`, 'm'), name);
		for (const name of CUT[file]?.exports ?? []) text = cut(text, new RegExp(`^export (?:const ${name}\\b[\\s\\S]*?;\n(?=\n)|function ${name}\\([\\s\\S]*?\n}\n)`, 'm'), name);
		if (CUT[file]?.from) text = cut(text, new RegExp(`\\n${RegExp.escape(CUT[file].from)}[\\s\\S]*$`), CUT[file].from);
		if (SWAP[file]) {
			const [theirs, ours, line] = SWAP[file];
			if (!text.includes(theirs)) throw new Error(`Nothing to swap in ${file}`);
			text = `${line}\n${text.replace(theirs, ours)}`;
		}
		if (FETCHES.includes(file)) text = `import { dmmFetch } from '@/webStubs/dmmFetch';\n${text.replace(/(?<![\w.])fetch\(/g, 'dmmFetch(')}`;
		if (text.includes("'react-hot-toast'")) text = text.replace("'react-hot-toast'", "'@/react-hot-toast'");
		text = text.replace(/(from\s+|import\s*\(\s*)'(@\/|\.\.?\/)([^']+)'/g, (_all, lead, prefix, rest) => {
			const id = prefix === '@/' ? rest.replace(/^webStubs\//, '') : relative('.', join(dirname(file), prefix + rest));
			const stub = STUBS.includes(id) || id === 'dmmFetch' || id === 'languageNames';
			const target = stub ? null : find(id);
			if (!stub && !target) throw new Error(`${file} imports ${id}, which was not found`);
			if (target) todo.push(target);
			const path = relative(dirname(join(out, file)), stub ? join('src/webStubs', id) : join(out, id));
			return `${lead}'${path.startsWith('.') ? path : `./${path}`}'`;
		});
		text = `// Copied from dmm src/${file} by tools/vendor-web.mjs. Do not edit here.\n${text}`;
	}
	mkdirSync(dirname(join(out, file)), { recursive: true });
	writeFileSync(join(out, file), text);
}
const scripts = Object.fromEntries(SCRIPTS.map((name) => [name, readFileSync(join(web, 'scripts/rex-zurg', `${name}.py`), 'utf8')]));
writeFileSync(join(out, 'rexZurgScripts.ts'), `// Copied from dmm scripts/rex-zurg by tools/vendor-web.mjs. Do not edit here.\nexport const rexZurgScripts = ${JSON.stringify(scripts, null, '\t')};\n`);
const revision = execFileSync('git', ['-C', web, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
writeFileSync(join(out, 'REVISION'), `${revision}\n`);
console.log(`${done.size} files from dmm ${revision.slice(0, 8)}`);
