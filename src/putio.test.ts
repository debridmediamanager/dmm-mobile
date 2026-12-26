import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startDeviceLogin } from './auth';
import { bulkBlocker, deleteNote } from './core';
import { addMagnet, addTorrentFile, deleteLibraryItem, getLibraryDetail, listLibrary, resolveFile, validateCredential } from './providerApi';
import oauth from './test/fixtures/putio/oauth.json';
import unpaid from './test/fixtures/putio/recorded-2026-11-15.json';
import paid from './test/fixtures/putio/recorded-paid-2026-11-15.json';
import { _testing } from './web/services/putio';

type Recorded = { status: number; body: unknown };
const answer = ({ status, body }: Recorded) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** put.io answering from its recordings, by method and path; every call is kept. */
const putio = (routes: Record<string, Recorded | Recorded[]>) => {
	const calls: { at: string; body: string; auth: string | null }[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: RequestInit = {}) => {
			const { host, pathname } = new URL(url);
			const at = `${init.method ?? 'GET'} ${host === 'upload.put.io' ? 'upload:' : ''}${pathname.replace('/v2', '')}`;
			calls.push({ at, body: init.body instanceof FormData ? 'multipart' : String(init.body ?? ''), auth: new Headers(init.headers).get('authorization') });
			const route = routes[at];
			const next = Array.isArray(route) ? route.shift() : route;
			if (!next) throw new Error(`unexpected ${at}`);
			return answer(next);
		})
	);
	return calls;
};
const lastPage = { status: 200, body: { ...paid['transfers-list-continue'].body, cursor: null } };

beforeEach(() => _testing.resetRateLimit());
afterEach(() => vi.unstubAllGlobals());

describe('put.io library', () => {
	it('lists every page of transfers as rows, the token in a header only', async () => {
		const calls = putio({ 'GET /transfers/list': paid['transfers-list-four'], 'POST /transfers/list/continue': lastPage });
		const rows = await listLibrary('pt', 'TOKEN');
		expect(rows.map((row) => [row.id, row.status, row.title])).toEqual([
			['pt:9004', 'finished', 'Big Buck Bunny'],
			['pt:9005', 'finished', 'Sintel'],
			['pt:9003', 'downloading', expect.any(String)],
			['pt:9002', 'finished', expect.any(String)],
		]);
		expect(rows[0]).toMatchObject({ provider: 'pt', hash: 'dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c', progress: 100, added: '2026-11-15T04:02:00.000Z' });
		expect(calls.map((call) => call.auth)).toEqual(['Bearer TOKEN', 'Bearer TOKEN']);
	});

	it('fails as a whole when a later page cannot be read, instead of showing a library that shrank', async () => {
		putio({ 'GET /transfers/list': paid['transfers-list-four'], 'POST /transfers/list/continue': { status: 500, body: {} } });
		await expect(listLibrary('pt', 'TOKEN')).rejects.toMatchObject({ provider: 'pt', status: 500 });
	});

	it('reads the files of a folder transfer, of a single file, and of one whose files are gone', async () => {
		putio({ 'GET /transfers/9001': paid['transfer-completed'], 'GET /files/list': paid['files-list-folder'] });
		const item = await getLibraryDetail('pt', 'TOKEN', 'pt:9001');
		expect(item.filesLoaded).toBe(true);
		expect(item.files.map((file) => file.name)).toContain('Big Buck Bunny.en.srt');
		putio({ 'GET /transfers/9001': paid['transfer-completed'], 'GET /files/list': paid['files-list-of-file'] });
		expect((await getLibraryDetail('pt', 'TOKEN', 'pt:9001')).files).toEqual([{ id: '5101', name: 'debian-13.7.0-amd64-netinst.iso', path: 'debian-13.7.0-amd64-netinst.iso', size: 792723456 }]);
		putio({ 'GET /transfers/9001': paid['transfer-completed'], 'GET /files/list': paid['files-list-deleted-folder'] });
		expect((await getLibraryDetail('pt', 'TOKEN', 'pt:9001')).files).toEqual([]);
	});

	it('asks for a file link only by a real file id', async () => {
		const calls = putio({ 'GET /files/5002/url': paid['file-url'] });
		const item = { id: 'pt:9001' } as never;
		expect(await resolveFile('pt', 'TOKEN', item, '5002')).toMatch(/^https:\/\/s00\.put\.io\/download\/5002/);
		await expect(resolveFile('pt', 'TOKEN', item, '0')).rejects.toThrow('not a put.io file');
		expect(calls).toHaveLength(1);
	});
});

describe('put.io changes', () => {
	const hash = 'dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c';

	it('checks the space, then adds; nothing is added when it cannot fit', async () => {
		const calls = putio({ 'POST /transfers/info': paid['transfers-info-paid'], 'POST /transfers/add': paid['transfers-add-known'] });
		await addMagnet('pt', 'TOKEN', hash);
		expect(new URLSearchParams(calls[1].body).get('url')).toBe(`magnet:?xt=urn:btih:${hash}`);
		const full = putio({ 'POST /transfers/info': { status: 200, body: { ...paid['transfers-info-paid'].body, disk_avail: 1 } } });
		await expect(addMagnet('pt', 'TOKEN', hash)).rejects.toThrow('Not enough space on put.io');
		expect(full.map((call) => call.at)).toEqual(['POST /transfers/info']);
	});

	it('says an account without a plan cannot add', async () => {
		putio({ 'POST /transfers/info': paid['transfers-info-paid'], 'POST /transfers/add': unpaid['transfers-add-unpaid'] });
		await expect(addMagnet('pt', 'TOKEN', hash)).rejects.toThrow('no active plan');
	});

	it('uploads a .torrent to the upload host', async () => {
		const calls: string[] = [];
		vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
			if (url === 'file:///a.torrent') return new Response('d4:infoe');
			calls.push(url);
			const form = init!.body as FormData;
			expect([(form.get('file') as File).size, form.get('torrent')]).toEqual([8, 'true']);
			return answer(paid['files-upload-torrent']);
		}));
		await addTorrentFile('pt', 'TOKEN', { uri: 'file:///a.torrent', name: 'a.torrent' });
		expect(calls).toEqual(['https://upload.put.io/v2/files/upload']);
	});

	it('deletes the files, then the transfer, one row at a time', async () => {
		const seeding = { status: 200, body: { ...paid['transfer-completed'].body, transfer: { ...paid['transfer-completed'].body.transfer, status: 'SEEDING' } } };
		const ok = paid['files-delete'];
		const calls = putio({ 'GET /transfers/9001': seeding, 'GET /transfers/9002': paid['transfer-completed'], 'POST /files/delete': ok, 'POST /transfers/cancel': ok, 'POST /transfers/remove': ok });
		await Promise.all([deleteLibraryItem('pt', 'TOKEN', 'pt:9001'), deleteLibraryItem('pt', 'TOKEN', 'pt:9002')]);
		expect(calls.map((call) => call.at)).toEqual([
			'GET /transfers/9001', 'POST /files/delete', 'POST /transfers/cancel', 'POST /transfers/remove',
			'GET /transfers/9002', 'POST /files/delete', 'POST /transfers/cancel',
		]);
		expect(calls[1].body).toBe('file_ids=5001');
	});

	it('never deletes on an id it cannot read, nor the root folder, nor the transfer when its files stayed', async () => {
		const none = putio({});
		await expect(deleteLibraryItem('pt', 'TOKEN', 'pt:0')).rejects.toThrow('not a put.io item');
		expect(none).toEqual([]);
		const root = { status: 200, body: { ...paid['transfer-completed'].body, transfer: { ...paid['transfer-completed'].body.transfer, file_id: 0 } } };
		const calls = putio({ 'GET /transfers/9001': root, 'POST /transfers/cancel': paid['transfers-cancel-completed'] });
		await deleteLibraryItem('pt', 'TOKEN', 'pt:9001');
		expect(calls.map((call) => call.at)).not.toContain('POST /files/delete');
		const failed = putio({ 'GET /transfers/9001': paid['transfer-completed'], 'POST /files/delete': { status: 500, body: {} } });
		await expect(deleteLibraryItem('pt', 'TOKEN', 'pt:9001')).rejects.toThrow('server error');
		expect(failed).toHaveLength(2);
	});

	it('says before a delete what happens to the files, and offers no reinsert', () => {
		const row = { provider: 'pt' } as never;
		expect(deleteNote([row])).toMatch(/for good if its trash is off/);
		expect(deleteNote([{ provider: 'rd' } as never])).toBe('');
		expect(bulkBlocker('reinsert', [row])?.message).toMatch(/put\.io have no reinsert/);
	});
});

describe('put.io sign-in', () => {
	it('polls the link code until it hands back a token', async () => {
		const calls = putio({ 'GET /oauth2/oob/code': { status: 200, body: oauth.code }, 'GET /oauth2/oob/code/TZLUOH': [{ status: 200, body: oauth.pending }, { status: 503, body: {} }, { status: 200, body: oauth.linked }] });
		const login = await startDeviceLogin('pt');
		expect(login).toMatchObject({ userCode: 'TZLUOH', verificationUrl: 'https://app.put.io/link?code=TZLUOH', expiresIn: 3600 });
		expect([await login.poll(), await login.poll(), await login.poll()]).toEqual(['pending', 'pending', { token: 'FIXTURETOKEN00000000' }]);
		expect(calls.every((call) => call.auth === null)).toBe(true);
	});

	it('ends on a used or expired code', async () => {
		putio({ 'GET /oauth2/oob/code': { status: 200, body: oauth.code }, 'GET /oauth2/oob/code/TZLUOH': unpaid['transfer-missing'] });
		await expect((await startDeviceLogin('pt')).poll()).rejects.toMatchObject({ code: 'expired_token' });
	});

	it('takes an account without a plan, as DMM web does, and refuses a bad token', async () => {
		putio({ 'GET /account/info': unpaid['account-info-unpaid'] });
		expect(await validateCredential('pt', 'TOKEN')).toEqual({ id: '424242', label: 'someone' });
		putio({ 'GET /account/info': unpaid['bad-token'] });
		await expect(validateCredential('pt', 'TOKEN')).rejects.toMatchObject({ code: 'bad_token', message: 'put.io sign-in is no longer valid. Sign in again.' });
	});
});
