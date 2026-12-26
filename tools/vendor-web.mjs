// Copies DMM web's own pure modules (filters, ranking, naming) into src/web, with their tests, so the app judges
// releases exactly as DMM web does. Run: node tools/vendor-web.mjs ../dmm   (a clean checkout of dmm's main)
// Never edit src/web by hand, stubs apart: change dmm, then run this again. To add a module, add it to MODULES.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const MODULES = [
	'utils/quickSearch', 'utils/bestMatch', 'utils/results', 'utils/usenetMerge', 'utils/subtitleCoverage', 'utils/releaseTokens', 'utils/resolutionTokens',
	'utils/tvEpisodes', 'utils/seasonFilter', 'utils/yearFilter', 'utils/mergeSearchResults', 'utils/tbHeldElsewhere', 'utils/seasonPacks', 'utils/trackLanguageOptions',
	'utils/hashlistGrouping', 'utils/contentRequest', 'utils/wantedProgress', 'utils/nzbSanitize',
	'utils/nzbName', 'utils/setupQuestionnaire', 'utils/rexCompose', 'utils/rexComposeLink', 'utils/sponsorProviders', 'utils/stremioLinks', 'services/sabnzbdProxy', 'services/rateLimit/configs',
];
/** Tests worth carrying: those that need only the modules here and their fixtures. */
const TESTS = ['utils/releaseTokens', 'utils/resolutionTokens', 'utils/bestMatch', 'utils/quickSearch', 'utils/usenetMerge', 'utils/subtitleCoverage', 'utils/rexComposeLink'];
/** The helpers a rex + zurg Compose project carries, read as text by DMM's /rex-zurg. */
const SCRIPTS = ['setup', 'plex', 'webdav'];
/** Written by hand for the app in src/webStubs: these reach the network, the DOM or web-only packages. */
const STUBS = ['services/allDebrid', 'services/easynews', 'services/nzb2rd'];
/** Web markup inside otherwise shared modules: these exports, and imports only they use, are left out. */
const CUT = { 'utils/results.tsx': { exports: ['torrentPrefix', 'btnIcon', 'btnLabel'], imports: ['lucide-react', '@/utils/providerColors'] } };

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
		for (const name of CUT[file]?.exports ?? []) text = cut(text, new RegExp(`^export const ${name} = [\\s\\S]*?;\n(?=\n)`, 'm'), name);
		text = text.replace(/(from\s+|import\s*\(\s*)'(@\/|\.\.?\/)([^']+)'/g, (_all, lead, prefix, rest) => {
			const id = prefix === '@/' ? rest : relative('.', join(dirname(file), prefix + rest));
			const stub = STUBS.includes(id);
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
