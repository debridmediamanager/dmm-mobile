import tbUsenetCreated from './test/fixtures/tb-usenet-create-2026-11-03.json';
import programListings from './test/fixtures/dmm-program-listings-torbox-2026-12-25.json';
import tbUsenetRestricted from './test/fixtures/tb-usenet-create-plan-restricted-2026-11-03.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	_testing,
	addMagnet,
	addTorrentFile,
	cachedHashes,
	findRealDebridUncached,
	getLibraryDetail,
	heldLinks,
	listLibrary,
	ProviderApiError,
	reinsertItem,
	resolveFile,
	validateCredential,
} from './providerApi';
import rdMovie from './test/fixtures/rdinfo_movie.json';
import rdTv from './test/fixtures/rdinfo_tv.json';
import pmFinishedNull from './test/fixtures/pm-transfer-list-finished-null-progress-2026-11-09.json';
import rdVideoOnly from './test/fixtures/rd-info-video-only-selection-2026-11-09.json';
import rdLinksByLimit from './test/fixtures/rd-torrents-links-by-limit-2026-11-09.json';
import type { LibraryItem } from './model';
import rdFixture from './test/fixtures/rd-bdmv-single-selection-2026-10-12.json';
import adFilesFixture from './test/fixtures/adfiles.json';
import adStatusFixture from './test/fixtures/adstatus.json';
import rdArchived from './test/fixtures/rd-info-archived-selection-2026-11-09.json';
import rdEncodedXt from './test/fixtures/rd-addmagnet-encoded-xt-2026-11-09.json';
import { parseBtihMagnet } from './validation';
import tbFreePlan from './test/fixtures/tb-user-me-free-plan-2026-11-09.json';
import tbMylist from './test/fixtures/tb-torrents-mylist-files-and-no-files-2026-12-04.json';

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

afterEach(() => vi.unstubAllGlobals());

describe('provider API envelopes and pagination', () => {
	// A 1,000-row TorBox page of season packs ran a Galaxy S26 Ultra out of Java heap while
	// expo/fetch turned the body into a string (Play vitals, 1.3.0, 2026-11-15).
	it('lists TorBox in pages of at most 200 rows', async () => {
		const limits: number[] = [];
		const fetchMock = vi.fn((url: string) => {
			const params = new URL(url).searchParams;
			const offset = Number(params.get('offset'));
			const limit = Number(params.get('limit'));
			if (url.includes('/torrents/mylist')) limits.push(limit);
			const total = url.includes('/torrents/mylist') ? 450 : 0;
			const data = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => ({
				id: offset + i, name: `t${offset + i}`, download_finished: true, download_present: true, size: 1, files: [],
			}));
			return Promise.resolve(jsonResponse({ success: true, data }));
		});
		vi.stubGlobal('fetch', fetchMock);
		const items = await listLibrary('tb', 'secret-token');
		expect(items).toHaveLength(450);
		expect(new Set(items.map((item) => item.id)).size).toBe(450);
		expect(Math.max(...limits)).toBeLessThanOrEqual(200);
	});

	// 200 rows a page did not bound the body: each row carried every file (about 880 bytes each), so a page of
	// releases with many files still ran to tens of megabytes. A 99 MB page with one non-ASCII name reproduced the
	// Play crash on a Pixel 6 (256 MB heap): StringFactory.newStringFromUtf8Bytes asked for 199 MB (2026-12-04).
	it('lists TorBox without file lists, so the body does not grow with files, and reads files per item', async () => {
		const serve = (copies: number) => {
			const urls: string[] = [];
			let bytes = 0;
			const withFiles = tbMylist.withFiles.data.map((row) => ({
				...row,
				files: Array.from({ length: copies }, (_, copy) => row.files.map((file) => ({ ...file, id: copy * 1000 + file.id, name: `${file.name}.${copy}` }))).flat(),
			}));
			const fetchMock = vi.fn((url: string) => {
				urls.push(url);
				const params = new URL(url).searchParams;
				const id = params.get('id');
				const torrents = url.includes('/torrents/mylist');
				// TorBox's answer: files: null on every row with files=false, every file otherwise.
				const rows = !torrents ? [] : id ? withFiles.filter((row) => String(row.id) === id) : params.get('files') === 'false' ? tbMylist.withoutFiles.data : withFiles;
				const body = JSON.stringify({ ...tbMylist.withoutFiles, data: rows });
				if (!id) bytes += body.length;
				return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }));
			});
			vi.stubGlobal('fetch', fetchMock);
			return { urls, bytes: () => bytes };
		};

		const small = serve(1);
		await listLibrary('tb', 'secret-token');
		const large = serve(500);
		const items = await listLibrary('tb', 'secret-token');
		expect(large.bytes()).toBe(small.bytes());
		expect(large.bytes()).toBeLessThan(10_000);
		expect(large.urls.filter((url) => url.includes('/mylist'))).toHaveLength(3);
		for (const url of large.urls) expect(new URL(url).searchParams.get('files')).toBe('false');
		expect(items.map((item) => [item.title, item.filesLoaded, item.files.length])).toEqual([['Tears of Steel', false, 0], ['Sintel', false, 0]]);

		const sintel = await getLibraryDetail('tb', 'secret-token', items[1].id);
		expect(sintel.filesLoaded).toBe(true);
		expect(sintel.files).toHaveLength(11 * 500);
		expect(sintel.files[0].name).toBe('Sintel/poster.jpg.0');
	});

	it('walks every Real-Debrid page advertised by x-total-count', async () => {
		const fetchMock = vi.fn((url: string) => {
			const page = new URL(url).searchParams.get('page');
			return Promise.resolve(jsonResponse(
				page === '1'
					? [{ id: '1', filename: 'one.mkv', hash: 'a'.repeat(40), bytes: 1, progress: 100, status: 'downloaded', added: '2026-01-01' }]
					: [{ id: '2', filename: 'two.mkv', hash: 'b'.repeat(40), bytes: 2, progress: 100, status: 'downloaded', added: '2026-01-02' }],
				200,
				{ 'x-total-count': '2' }
			));
		});
		vi.stubGlobal('fetch', fetchMock);
		const rows = await listLibrary('rd', 'secret-token');
		expect(rows).toHaveLength(2);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(String(fetchMock.mock.calls[0]?.[0] ?? '')).not.toContain('secret-token');
	});

	it('treats TorBox success:false at HTTP 200 as a provider failure', async () => {
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse({ success: false, error: 'plan restricted' }))));
		await expect(listLibrary('tb', 'secret-token')).rejects.toMatchObject({ code: 'business_error' });
	});

	it('fails the TorBox library as a whole when one subtype cannot be read', async () => {
		vi.stubGlobal('fetch', vi.fn((url: string) => {
			if (url.includes('/webdl/mylist')) return Promise.resolve(jsonResponse({ success: false, error: 'web disabled' }));
			return Promise.resolve(jsonResponse({ success: true, data: [{ id: 1, name: 'partial', download_finished: true, download_present: true, files: [] }] }));
		}));
		await expect(listLibrary('tb', 'secret-token')).rejects.toMatchObject({ provider: 'tb' });
	});

	it('rejects a malformed Real-Debrid list response instead of erasing the library', async () => {
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse({}))))
		await expect(listLibrary('rd', 'secret-token')).rejects.toMatchObject({ code: 'invalid_response' });
	});

	it('does not retain AllDebrid direct links while listing a library', async () => {
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse({
			status: 'success',
			data: { magnets: [{ id: 1, filename: 'movie.mkv', statusCode: 4, links: [{ filename: 'movie.mkv', size: 12, link: 'https://ad.example/signed' }] }] },
		}))));
		const rows = await listLibrary('ad', 'secret-token');
		expect(rows[0]?.files[0]?.link).toBeUndefined();
	});

	it('validates account credentials with read-only requests and reports bad HTTP auth', async () => {
		const fetchMock = vi.fn((..._args: unknown[]) => Promise.resolve(jsonResponse({ error: 'invalid token' }, 401)));
		vi.stubGlobal('fetch', fetchMock);
		await expect(validateCredential('dl', 'bad-token')).rejects.toBeInstanceOf(ProviderApiError);
		expect(String(fetchMock.mock.calls[0]?.[0] ?? '')).toContain('/account/infos');
		expect(String(fetchMock.mock.calls[0]?.[0] ?? '')).not.toContain('bad-token');
	});

	it('rejects invalid magnets before any provider mutation request', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		for (const provider of ['rd', 'ad', 'tb', 'pm', 'oc', 'dl'] as const) {
			await expect(addMagnet(provider, 'token', 'magnet:?xt=urn:btih:not-a-v1-hash')).rejects.toMatchObject({ code: 'invalid_magnet' });
		}
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('does not hand out a Real-Debrid archive link as one of the files packed into it', async () => {
		// Nine files selected, one link back: Real-Debrid served them as Sintel.rar (2026-11-09).
		const files = _testing.rdFiles(rdArchived);
		expect(files.filter((file) => file.selected)).toHaveLength(9);
		expect(files.some((file) => file.link)).toBe(false);
		const fetchMock = vi.fn((url: string) => {
			if (url.includes('/torrents/info/')) return Promise.resolve(jsonResponse(rdArchived));
			throw new Error(`unexpected ${url}`);
		});
		vi.stubGlobal('fetch', fetchMock);
		const item = _testing.normalizeRd(rdArchived, files);
		const mp4 = files.find((file) => file.name === '/Sintel.mp4')!;
		await expect(resolveFile('rd', 'secret-token', item, mp4.id)).rejects.toMatchObject({ code: 'archived_selection' });
		const srt = files.find((file) => file.name === '/Sintel.de.srt')!;
		await expect(resolveFile('rd', 'secret-token', item, srt.id)).rejects.toMatchObject({ code: 'archived_selection' });
	});

	it('uses the selected-file cursor for Real-Debrid links', async () => {
		const recorded = rdFixture.info.RHYN5ZZJ6X6CI;
		const selected = (recorded.files as Array<Record<string, unknown>>)[0];
		const unselected = (recorded.files as Array<Record<string, unknown>>)[1];
		const row = {
			...recorded,
			files: [{ ...unselected, id: 99, selected: 0 }, selected],
			links: ['https://real-debrid.com/d/ABCDEFGHIJKLMXYZ'],
		};
		const item = _testing.normalizeRd(row, [
			{ id: '1', name: String(selected.path), size: Number(selected.bytes) },
		]);
		const fetchMock = vi.fn((url: string) => {
			if (url.includes('/torrents/info/')) return Promise.resolve(jsonResponse(row));
			if (url.endsWith('/unrestrict/link')) return Promise.resolve(jsonResponse({ download: 'https://cdn.example/movie.mkv' }));
			throw new Error(`unexpected ${url}`);
		});
		vi.stubGlobal('fetch', fetchMock);
		await expect(resolveFile('rd', 'secret-token', item, '1')).resolves.toBe('https://cdn.example/movie.mkv');
		const unrestrict = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).find(([url]) => String(url).endsWith('/unrestrict/link'));
		expect(new URLSearchParams(String(unrestrict?.[1]?.body ?? '')).get('link')).toBe(
			'https://real-debrid.com/d/ABCDEFGHIJKLM'
		);
	});

	it('runs AllDebrid detail/files through link unlock', async () => {
		const status = { ...adStatusFixture, status: 'Ready' };
		const fetchMock = vi.fn((url: string) => {
			if (url.endsWith('/magnet/status')) return Promise.resolve(jsonResponse({ status: 'success', data: { magnets: [status] } }));
			if (url.endsWith('/magnet/files')) return Promise.resolve(jsonResponse(adFilesFixture));
			if (url.endsWith('/link/unlock')) return Promise.resolve(jsonResponse({ status: 'success', data: { link: 'https://cdn.example/breadwinner.mkv' } }));
			throw new Error(`unexpected ${url}`);
		});
		vi.stubGlobal('fetch', fetchMock);
		const item = await getLibraryDetail('ad', 'secret-token', `ad:${String(status.id)}`);
		const file = item.files.find((entry) => entry.name.endsWith('.mkv'));
		expect(file).toBeDefined();
		await expect(resolveFile('ad', 'secret-token', item, file!.id)).resolves.toBe('https://cdn.example/breadwinner.mkv');
		expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain('https://api.alldebrid.com/v4.1/link/unlock');
	});

	it('surfaces an AllDebrid unlock envelope error', async () => {
		vi.stubGlobal('fetch', vi.fn((url: string) => {
			if (url.endsWith('/link/unlock')) return Promise.resolve(jsonResponse({ status: 'error', error: { code: 'LINK_HOST_NOT_SUPPORTED', message: 'unsupported host' } }));
			throw new Error(`unexpected ${url}`);
		}));
		const item: LibraryItem = {
			id: 'ad:1', provider: 'ad', title: 'movie', filename: 'movie', hash: '', size: 1,
			progress: 100, status: 'finished', serviceStatus: 'Ready', added: new Date(0).toISOString(),
			files: [{ id: 'movie.mkv', name: 'movie.mkv', size: 1, link: 'https://alldebrid.com/f/locked' }],
		};
		await expect(resolveFile('ad', 'secret-token', item, 'movie.mkv')).rejects.toMatchObject({ provider: 'ad' });
	});

	it('rejects a per-magnet AllDebrid upload error inside a successful envelope', async () => {
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse({
			status: 'success',
			data: { magnets: [{ error: { code: 'MAGNET_INVALID', message: 'invalid magnet' } }] },
		}))));
		await expect(addMagnet('ad', 'secret-token', 'magnet:?xt=urn:btih:' + 'a'.repeat(40))).rejects.toMatchObject({ provider: 'ad' });
	});

	it('sends TorBox requestdl token and authorization for torrent, web, and usenet files', async () => {
		const fetchMock = vi.fn(() => Promise.resolve(jsonResponse({ success: true, data: 'https://cdn.example/file' })));
		vi.stubGlobal('fetch', fetchMock);
		const cases = [
			['tb:11', 'torrent_id'],
			['tb:w:22', 'web_id'],
			['tb:u:33', 'usenet_id'],
		] as const;
		for (const [id, key] of cases) {
			const item: LibraryItem = {
				id, provider: 'tb', title: id, filename: id, hash: '', size: 1, progress: 100,
				status: 'finished', serviceStatus: 'completed', added: new Date(0).toISOString(),
				files: [{ id: '7', name: 'file.mkv', size: 1 }],
			};
			await expect(resolveFile('tb', 'secret-token', item, '7')).resolves.toBe('https://cdn.example/file');
			const [url, init] = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).at(-1)!;
			const parsed = new URL(String(url));
			expect(parsed.searchParams.get('token')).toBe('secret-token');
			expect(parsed.searchParams.get(key)).toBe(id.split(':').at(-1));
			expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Bearer secret-token' });
		}
	});

	it('does not treat one-percent Debrid-Link progress as complete', () => {
		const item = _testing.normalizeDebridLink({
			id: 'dl-1', name: 'one-percent', created: 1, hashString: 'a'.repeat(40), status: 4,
			totalSize: 100, downloadPercent: 1, files: [],
		});
		expect(item.status).toBe('downloading');
		expect(item.progress).toBe(1);
	});

	it('uses both Debrid-Link id filters and follows an advancing short page', async () => {
		const fetchMock = vi.fn((url: string) => {
			const parsed = new URL(url);
			if (parsed.pathname.endsWith('/seedbox/list') && parsed.searchParams.has('id')) {
				expect(parsed.searchParams.get('id')).toBe('wanted');
				expect(parsed.searchParams.get('ids')).toBe('wanted');
				return Promise.resolve(jsonResponse({ success: true, value: [{ id: 'wanted', name: 'wanted', created: 1, hashString: 'a'.repeat(40), status: 100, totalSize: 1, downloadPercent: 100, files: [{ id: 'f', name: 'wanted.mkv', size: 1, downloadUrl: 'https://cdn.example/wanted' }] }], pagination: { next: -1 } }));
			}
			if (parsed.pathname.endsWith('/seedbox/list') && parsed.searchParams.get('page') === '0') {
				return Promise.resolve(jsonResponse({ success: true, value: [{ id: 'wanted', name: 'wanted', created: 1, hashString: 'a'.repeat(40), status: 100, totalSize: 1, downloadPercent: 100, isZip: true }], pagination: { next: 1 } }));
			}
			if (parsed.pathname.endsWith('/seedbox/list') && parsed.searchParams.get('page') === '1') {
				return Promise.resolve(jsonResponse({ success: true, value: [], pagination: { next: -1 } }));
			}
			throw new Error(`unexpected ${url}`);
		});
		vi.stubGlobal('fetch', fetchMock);
		const rows = await listLibrary('dl', 'secret-token');
		expect(rows).toHaveLength(1);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		const item = await getLibraryDetail('dl', 'secret-token', 'dl:wanted');
		expect(item.files[0]?.id).toBe('f');
	});

	it('locks a Debrid-Link endpoint for an hour after floodDetected', async () => {
		_testing.resetDebridLinkFloodLockouts();
		const fetchMock = vi.fn(() => Promise.resolve(jsonResponse({ success: false, error: 'floodDetected' })));
		vi.stubGlobal('fetch', fetchMock);
		await expect(validateCredential('dl', 'secret-token')).rejects.toMatchObject({ code: 'floodDetected' });
		await expect(validateCredential('dl', 'secret-token')).rejects.toMatchObject({ code: 'floodDetected' });
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('keeps Premiumize identities and converts transfer entry timestamps from seconds', () => {
		const [transfer, folder, file] = _testing.buildPremiumizeItems(
			[{ id: 't1', name: 'Transfer', status: 'finished', progress: 1, folder_id: 'folder', file_id: null }],
			[{ id: 'folder', name: 'Folder', type: 'folder', created_at: 1_700_000_000 }, { id: 'folder2', name: 'Other', type: 'folder', created_at: 1_700_000_002 }],
			[{ id: 'i1', name: 'Movie.mkv', type: 'file', path: 'Folder/Movie.mkv', size: 10, created_at: 1_700_000_001 }],
		);
		expect(transfer?.id).toBe('pm:t:t1');
		expect(transfer?.added).toBe(new Date(1_700_000_001_000).toISOString());
		expect(folder?.id).toBe('pm:f:folder2');
		expect(file).toBeUndefined();
		const [unknown] = _testing.buildPremiumizeItems([{ id: 't2', name: 'Unknown', status: 'queued' }], [], []);
		expect(unknown?.added).toBe(new Date(0).toISOString());
	});

	it('keeps a fractional Premiumize transfer progress at its percentage value', () => {
		const [item] = _testing.buildPremiumizeItems(
			[{ id: 't-fraction', name: 'Fractional', status: 'running', progress: 0.005 }],
			[],
			[],
		);
		expect(item?.progress).toBe(0.5);
	});
});

describe('provider request envelopes', () => {
	it('reads a valid library envelope for all six providers', async () => {
		const magnet = { id: 'ad-1', filename: 'ad.mkv', hash: 'a'.repeat(40), size: 1, statusCode: 4, uploadDate: 1 };
		const fetchMock = vi.fn((url: string) => {
			if (url.includes('real-debrid.com/rest/1.0/torrents')) return Promise.resolve(jsonResponse([{ id: 'rd-1', filename: 'rd.mkv', hash: 'a'.repeat(40), bytes: 1, status: 'downloaded', progress: 100, added: '2026-01-01' }], 200, { 'x-total-count': '1' }));
			if (url.endsWith('/magnet/status')) return Promise.resolve(jsonResponse({ status: 'success', data: { magnets: [magnet] } }));
			if (url.includes('/torrents/mylist')) return Promise.resolve(jsonResponse({ success: true, data: [{ id: 1, name: 'tb', download_finished: true, download_present: true, size: 1, files: [] }] }));
			if (url.includes('/webdl/mylist')) return Promise.resolve(jsonResponse({ success: true, data: [{ id: 2, name: 'web', download_finished: true, download_present: true, size: 1, files: [] }] }));
			if (url.includes('/usenet/mylist')) return Promise.resolve(jsonResponse({ success: true, data: [{ id: 3, name: 'usenet', download_finished: true, download_present: true, size: 1, files: [] }] }));
			if (url.endsWith('/transfer/list')) return Promise.resolve(jsonResponse({ status: 'success', transfers: [] }));
			if (url.endsWith('/folder/list')) return Promise.resolve(jsonResponse({ status: 'success', content: [{ id: 'pm-folder', name: 'Cloud', type: 'folder', created_at: 1_700_000_000 }] }));
			if (url.endsWith('/item/listall')) return Promise.resolve(jsonResponse({ status: 'success', files: [] }));
			if (url.endsWith('/cloud/history')) return Promise.resolve(jsonResponse([{ requestId: 'oc-1', fileName: 'oc.mkv', status: 'downloaded', createdOn: '2026-01-01' }]));
			if (url.includes('/seedbox/list')) return Promise.resolve(jsonResponse({ success: true, value: [{ id: 'dl-1', name: 'dl', created: 1, hashString: 'a'.repeat(40), status: 100, totalSize: 1, downloadPercent: 100 }], pagination: { next: -1 } }));
			throw new Error(`unexpected ${url}`);
		});
		vi.stubGlobal('fetch', fetchMock);
		for (const provider of ['rd', 'ad', 'tb', 'pm', 'oc', 'dl'] as const) {
			const rows = await listLibrary(provider, 'secret-token');
			expect(rows.length, provider).toBeGreaterThan(0);
		}
	});
});

describe('sign-in account checks', () => {
	afterEach(() => _testing.resetDebridLinkFloodLockouts());

	it('refuses a free TorBox plan, which has no API access', async () => {
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse(tbFreePlan))));
		await expect(validateCredential('tb', 'key')).rejects.toMatchObject({ code: 'not_premium' });
	});

	it('refuses lapsed Premiumize, Offcloud and Debrid-Link accounts', async () => {
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse({ status: 'success', customer_id: '1', premium_until: 1 }))));
		await expect(validateCredential('pm', 'key')).rejects.toMatchObject({ code: 'not_premium' });
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse({ email: 'a@example.invalid', is_premium: false }))));
		await expect(validateCredential('oc', 'key')).rejects.toMatchObject({ code: 'not_premium' });
		_testing.resetDebridLinkFloodLockouts();
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse({ success: true, value: { username: 'u', accountType: 0 } }))));
		await expect(validateCredential('dl', 'key')).rejects.toMatchObject({ code: 'not_premium' });
	});

	it('accepts a premium Premiumize account and labels it by customer id', async () => {
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse({ status: 'success', customer_id: '704233992', premium_until: 1821398400 }))));
		await expect(validateCredential('pm', 'key')).resolves.toEqual({ id: '704233992', label: '704233992' });
	});
});

describe('adding a magnet', () => {
	it('sends Real-Debrid an xt it accepts; it refuses the percent-encoded form', async () => {
		// Real-Debrid answered the encoded xt with this 404 on 2026-11-09 and took the literal one.
		const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
			const magnet = new URLSearchParams(String(init?.body)).get('magnet') ?? '';
			return magnet.includes('urn%3Abtih%3A') ? jsonResponse(rdEncodedXt.body, rdEncodedXt.status) : jsonResponse({ id: 'NEWID' }, 201);
		});
		vi.stubGlobal('fetch', fetchMock);
		const typed = 'magnet:?xt=urn:btih:dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c&dn=Big.Buck.Bunny';
		await expect(addMagnet('rd', 'token', parseBtihMagnet(typed).magnet)).resolves.toBeUndefined();
		expect(new URLSearchParams(String(fetchMock.mock.calls[0][1]?.body)).get('magnet')).toBe(typed);
	});
});

describe('adds, reinserts and the cached-only paths', () => {
	const HASH = rdMovie.hash;
	type Call = { url: string; method: string; body: string };
	const record = (respond: (url: string, method: string) => unknown) => {
		const calls: Call[] = [];
		vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit = {}) => {
			const method = init.method ?? 'GET';
			calls.push({ url, method, body: typeof init.body === 'string' ? init.body : '' });
			return Promise.resolve(jsonResponse(respond(url, method)));
		}));
		return calls;
	};

	it('selects every video right after a Real-Debrid add, as DMM web does', async () => {
		const calls = record((url) => url.endsWith('/addMagnet') ? { id: 'NEW' } : url.includes('/torrents/info/') ? {
			status: 'waiting_files_selection',
			files: [{ id: 1, path: '/a/movie.mkv', bytes: 1, selected: 0 }, { id: 2, path: '/a/readme.nfo', bytes: 1, selected: 0 }, { id: 3, path: '/a/extra.mp4', bytes: 1, selected: 0 }],
		} : {});
		await addMagnet('rd', 'token', `magnet:?xt=urn:btih:${HASH}`);
		const select = calls.find((call) => call.url.includes('/selectFiles/NEW'));
		expect(new URLSearchParams(select?.body).get('files')).toBe('1,3');
	});

	it('sends Debrid-Link a bare hash, so it adds only what is cached', async () => {
		const calls = record(() => ({ success: true, value: { id: 'x' } }));
		await addMagnet('dl', 'token', HASH.toUpperCase());
		expect(new URLSearchParams(calls[0].body).get('url')).toBe(HASH);
		await addMagnet('rd', 'token', 'magnet:?xt=urn:btih:' + HASH).catch(() => undefined);
	});

	it('asks TorBox for cached-only adds and removes an uncached AllDebrid upload again', async () => {
		const tb = record(() => ({ success: true, data: { torrent_id: 1 } }));
		await addMagnet('tb', 'token', HASH, undefined, { cachedOnly: true });
		expect(new URLSearchParams(tb[0].body).get('add_only_if_cached')).toBe('true');

		const ad = record((url) => url.endsWith('/magnet/upload') ? { status: 'success', data: { magnets: [{ id: 77, hash: HASH, ready: false }] } } : { status: 'success', data: { magnets: [] } });
		await expect(addMagnet('ad', 'token', HASH, undefined, { cachedOnly: true })).rejects.toMatchObject({ code: 'not_cached' });
		expect(ad[2].url).toMatch(/\/magnet\/delete$/);
		expect(new URLSearchParams(ad[2].body).get('id')).toBe('77');
	});

	it('leaves a magnet AllDebrid was already downloading alone when a cached-only add meets it', async () => {
		const row = { id: 77, hash: HASH, filename: 'x', size: 1, status: 'Downloading', statusCode: 1, uploadDate: 1 };
		const ad = record((url) => ({ status: 'success', data: { magnets: [url.endsWith('/magnet/upload') ? { id: 77, hash: HASH, ready: false } : row] } }));
		await expect(addMagnet('ad', 'token', HASH, undefined, { cachedOnly: true })).rejects.toMatchObject({ code: 'not_cached' });
		expect(ad.filter(({ url }) => url.endsWith('/magnet/delete'))).toEqual([]);
	});

	it('reinserts on Real-Debrid with the old file selection, then deletes the old torrent', async () => {
		const calls = record((url, method) => {
			if (url.endsWith('/addMagnet')) return { id: 'NEW' };
			if (url.includes('/torrents/info/')) return rdMovie;
			if (method === 'DELETE') return null;
			return {};
		});
		await reinsertItem('token', { ..._testing.normalizeRd(rdMovie), id: `rd:${rdMovie.id}` });
		expect(new URLSearchParams(calls.find((call) => call.url.includes('/selectFiles/NEW'))?.body).get('files')).toBe('1');
		expect(calls.at(-1)).toMatchObject({ method: 'DELETE' });
		expect(calls.at(-1)?.url).toContain(`/torrents/delete/${rdMovie.id}`);
	});

	it('keeps a cached Real-Debrid torrent when a narrower selection would download again', async () => {
		const old = { ...rdTv, progress: 100 };
		const selected = _testing.rdFiles(old).filter((file) => file.selected).map((file) => file.id);
		const calls = record((url, method) => {
			if (url.endsWith('/addMagnet')) return { id: 'NEW' };
			if (url.includes('/torrents/info/NEW')) return { ...old, id: 'NEW', progress: 0, status: 'downloading' };
			if (url.includes('/torrents/info/')) return old;
			return method === 'DELETE' ? null : {};
		});
		expect(selected.length).toBeGreaterThan(1);
		await expect(reinsertItem('token', _testing.normalizeRd(old), selected.slice(0, 1))).rejects.toMatchObject({ code: 'not_cached' });
		const deletes = calls.filter((call) => call.method === 'DELETE').map((call) => call.url);
		expect(deletes).toEqual([expect.stringContaining('/torrents/delete/NEW')]);
	});

	it('keeps the old Real-Debrid torrent when a merge asked for a finished one with every file and got less', async () => {
		const old = { ...rdTv, progress: 100, status: 'downloaded' };
		const all = _testing.rdFiles(old).map((file) => file.id);
		const reinsertAs = async (fresh: Record<string, unknown>) => {
			const calls = record((url, method) => {
				if (url.endsWith('/addMagnet')) return { id: 'NEW' };
				if (url.includes('/torrents/info/NEW')) return { ...old, id: 'NEW', ...fresh };
				if (url.includes('/torrents/info/')) return old;
				return method === 'DELETE' ? null : {};
			});
			const outcome = await reinsertItem('token', _testing.normalizeRd(old), all, undefined, true).then(() => 'kept', (error) => error.code);
			return [outcome, calls.filter((call) => call.method === 'DELETE').map((call) => call.url.split('/').pop())];
		};
		const files = old.files.map((file) => ({ ...file, selected: 1 }));
		// Some files have no link of their own: expired, or packed into an archive nobody can check.
		expect(await reinsertAs({ files, links: old.links.slice(1) })).toEqual(['not_cached', ['NEW']]);
		expect(await reinsertAs({ files, status: 'downloading', progress: 40 })).toEqual(['not_cached', ['NEW']]);
		expect(await reinsertAs({ files, links: [] })).toEqual(['not_cached', ['NEW']]);
		expect(await reinsertAs({ files: files.map((file, index) => ({ ...file, selected: index ? 1 : 0 })) })).toEqual(['not_cached', ['NEW']]);
		expect(await reinsertAs({ files })).toEqual(['kept', [old.id]]);
	});

	it('says a Real-Debrid torrent is fully linked only with a link of its own for every selected file', async () => {
		const linked = async (links: unknown) => {
			record(() => ({ ...rdTv, status: 'downloaded', progress: 100, links }));
			return (await getLibraryDetail('rd', 'token', `rd:${rdTv.id}`)).linked;
		};
		expect(await linked(rdTv.links)).toBe(true);
		for (const links of [undefined, null, [], rdTv.links.slice(1), rdTv.links.map(() => ''), rdTv.links.map(() => rdTv.links[0])]) expect(await linked(links)).toBe(false);
	});

	it('takes a new Real-Debrid torrent out again when its files could not be selected or read, and says when that fails too', async () => {
		const failing = async (part: string, cleanup = 200) => {
			const deleted: string[] = [];
			vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
				if (init.method === 'DELETE') return deleted.push(url.split('/').pop()!), jsonResponse(cleanup === 200 ? {} : { error: 'later' }, cleanup);
				if (url.endsWith('/addMagnet')) return jsonResponse({ id: 'NEW' });
				if (url.includes(part)) return jsonResponse({ error: 'internal_error' }, 500);
				return jsonResponse(url.includes('/torrents/info/') ? { ...rdTv, status: 'downloaded', progress: 100 } : {});
			}));
			const error = await reinsertItem('token', _testing.normalizeRd(rdTv), ['1', '2'], undefined, true).then(() => null, (caught) => caught);
			return { deleted, error };
		};
		for (const part of ['/selectFiles/', '/info/NEW']) {
			const { deleted, error } = await failing(part);
			expect([deleted, error.status, error.message]).toEqual([['NEW'], 500, 'internal_error']);
		}
		const stuck = await failing('/selectFiles/', 503);
		expect([stuck.deleted, stuck.error.status]).toEqual([['NEW'], 500]);
		expect(stuck.error.message).toMatch(/internal_error.*unfinished copy/);
	});

	it('reannounces an active TorBox torrent and restarts a failed AllDebrid magnet', async () => {
		const tb = record(() => ({ success: true, data: null }));
		await reinsertItem('token', _testing.normalizeTorBox({ id: 5, name: 'x', active: true, download_state: 'stalled (no seeds)' }, 'torrent'));
		expect(JSON.parse(String((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body))).toEqual({ torrent_id: 5, operation: 'reannounce' });
		expect(tb[0].url).toMatch(/controltorrent$/);
		const ad = record(() => ({ status: 'success', data: { message: 'restarted' } }));
		await reinsertItem('token', _testing.normalizeAd({ ...adStatusFixture, statusCode: 7 }));
		expect(ad[0].url).toMatch(/\/magnet\/restart$/);
		expect(new URLSearchParams(ad[0].body).get('id')).toBe(String(adStatusFixture.id));
		await expect(reinsertItem('token', { ..._testing.normalizeAd(adStatusFixture), provider: 'pm' })).rejects.toMatchObject({ code: 'unsupported' });
	});

	it('marks which rows can be reinserted and which the provider no longer serves', () => {
		expect(_testing.normalizeRd(rdMovie)).toMatchObject({ reinsertable: true, uncached: false });
		expect(_testing.normalizeRd({ ...rdMovie, links: [] })).toMatchObject({ uncached: true });
		expect(_testing.normalizeAd(adStatusFixture)).toMatchObject({ reinsertable: false, uncached: false });
		expect(_testing.normalizeAd({ ...adStatusFixture, statusCode: 11 })).toMatchObject({ reinsertable: true, uncached: true });
		expect(_testing.normalizeTorBox({ id: 1, active: false, download_finished: true, download_present: true }, 'torrent').reinsertable).toBe(false);
		expect(_testing.normalizeTorBox({ id: 1, active: true }, 'web').reinsertable).toBe(false);
	});
});

describe('Real-Debrid list page size', () => {
	const serve = (limit100: unknown[]) => vi.fn((url: string) => {
		const limit = Number(new URL(url).searchParams.get('limit'));
		return Promise.resolve(jsonResponse(limit <= 100 ? limit100 : rdLinksByLimit.limit1000, 200, { 'x-total-count': '5' }));
	});

	it('does not call cached rows uncached from a large page, where RD drops their links', async () => {
		vi.stubGlobal('fetch', serve(rdLinksByLimit.limit100));
		const rows = await listLibrary('rd', 'token');
		expect(rows).toHaveLength(5);
		expect(rows.filter((row) => row.uncached).map((row) => row.title)).toEqual([]);
	});

	it('finds uncached rows from 100-row pages only', async () => {
		const fetchMock = serve(rdLinksByLimit.limit100.map((row, index) => (index === 1 ? { ...row, links: [] } : row)));
		vi.stubGlobal('fetch', fetchMock);
		const progress: number[] = [];
		expect([...(await findRealDebridUncached('token', (done) => progress.push(done)))]).toEqual([`rd:${rdLinksByLimit.limit100[1].id}`]);
		expect(fetchMock.mock.calls.every(([url]) => new URL(url).searchParams.get('limit') === '100')).toBe(true);
		expect(progress).toEqual([1]);
	});

	it('waits out a 429 and asks for the page again, since the token budget is shared with zurg', async () => {
		// 2026-11-09 on the Pixel 6, ymsita (also fun's production zurg): 4 parallel pages got too_many_requests.
		vi.useFakeTimers();
		try {
			let refused = false;
			vi.stubGlobal('fetch', vi.fn(() => {
				if (!refused) {
					refused = true;
					return Promise.resolve(jsonResponse({ error: 'too_many_requests', error_code: 34 }, 429));
				}
				return Promise.resolve(jsonResponse(rdLinksByLimit.limit100, 200, { 'x-total-count': '5' }));
			}));
			const pending = findRealDebridUncached('token');
			await vi.advanceTimersByTimeAsync(10_000);
			expect([...(await pending)]).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('torrent file uploads', () => {
	it('sends the file bytes as a Blob part, since expo/fetch refuses React Native {uri} parts', async () => {
		// 2026-11-09 on the Pixel 6: every multipart upload failed with "could not be reached" while
		// Real-Debrid's raw PUT of the same file worked. expo/fetch's convertFormData takes Blobs only.
		const bytes = new Uint8Array([100, 56, 58, 97, 110, 110, 111, 117, 110, 99, 101]);
		const bodies: unknown[] = [];
		vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit = {}) => {
			if (url.startsWith('file://')) return Promise.resolve(new Response(bytes));
			bodies.push(init.body);
			const body = url.includes('alldebrid') ? { status: 'success', data: { files: [{ name: 'sintel.torrent', id: 1 }] } }
				: url.includes('torbox') ? { success: true, data: { torrent_id: 1 } }
				: url.includes('premiumize') ? { status: 'success', id: 'x' }
				: url.includes('offcloud') ? { requestId: 'r1' }
				: { success: true, value: { id: 'x' } };
			return Promise.resolve(jsonResponse(body));
		}));
		const fields = { ad: 'files[]', tb: 'file', pm: 'src', oc: 'file', dl: 'file' } as const;
		for (const [provider, field] of Object.entries(fields)) {
			await addTorrentFile(provider as keyof typeof fields, 'token', { uri: 'file:///cache/sintel.torrent', name: 'sintel.torrent' });
			const part = (bodies.at(-1) as FormData).get(field);
			expect(part, provider).toBeInstanceOf(Blob);
			expect(new Uint8Array(await (part as Blob).arrayBuffer())).toEqual(bytes);
			// TorBox answers a part without a Content-Type with 400 BOZO_TORRENT "Torrent file is not
			// valid" (measured 2026-11-09), and a Blob read from a file:// URI has no type.
			expect((part as Blob).type, provider).toBe('application/x-bittorrent');
		}
	});
});

describe('an NZB for TorBox', () => {
	// Both answers are TorBox's own, 2026-11-03.
	it('goes to its Usenet downloads, and a plan without Usenet says so', async () => {
		const answers = [tbUsenetCreated, tbUsenetRestricted];
		const sent: { url: string; body: FormData }[] = [];
		vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit = {}) => {
			if (url.startsWith('file://')) return Promise.resolve(new Response('<nzb/>'));
			sent.push({ url, body: init.body as FormData });
			return Promise.resolve(jsonResponse(answers[sent.length - 1]));
		}));
		const nzb = { uri: 'file:///cache/Some.Release.nzb', name: 'Some.Release.nzb' };
		await addTorrentFile('tb', 'token', nzb);
		expect(sent[0].url).toContain('/usenet/createusenetdownload');
		expect((sent[0].body.get('file') as File).name).toBe('Some.Release.nzb');
		expect((sent[0].body.get('file') as File).type).toBe('application/x-nzb');
		await expect(addTorrentFile('tb', 'token', nzb)).rejects.toThrow('not available on your plan');
	});
});

describe('Premiumize finished transfers', () => {
	it('shows a finished transfer as 100%, though Premiumize reports its progress as null', () => {
		const items = _testing.buildPremiumizeItems(pmFinishedNull.transfers, [], []);
		expect(items.map((item) => [item.status, item.progress])).toEqual([['finished', 100], ['finished', 100]]);
	});
});

describe('Premiumize info hashes', () => {
	it("lists a transfer with the hash its source names, so the library knows a release it holds", async () => {
		const hash = '432657c77bc96e9aa558b059b207911b6e22412b';
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			if (url.includes('/transfer/list')) return jsonResponse({ status: 'success', transfers: [{ id: '67RalMd4WY0LPdvGmdPJRQ', name: 'big-buck-bunny-2008-1080p-60fps', status: 'finished', progress: null, folder_id: 'f', file_id: null }] });
			if (url.includes('/job/src')) return { status: 302, headers: { get: () => `magnet:?xt=urn:btih:${hash}&dn=Big+Buck+Bunny` } };
			return jsonResponse({ status: 'success', content: [], files: [] });
		}));
		expect((await listLibrary('pm', 'secret-token')).map((item) => item.hash)).toEqual([hash]);
	});
});

describe('Real-Debrid files outside the selection', () => {
	it('says an unselected file is not selected, not that the selection was packed into an archive', async () => {
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse(rdVideoOnly))));
		const item = { ..._testing.normalizeRd(rdVideoOnly, _testing.rdFiles(rdVideoOnly, false)), id: `rd:${rdVideoOnly.id}` };
		const subtitle = item.files.find((file) => file.name.endsWith('.srt') && !file.selected);
		await expect(resolveFile('rd', 'token', item, subtitle!.id)).rejects.toMatchObject({ code: 'not_selected' });
	});
});

describe('Real-Debrid past the last page', () => {
	it('reads an empty 204 page as the end, as RD answers when the library shrank while paging', async () => {
		// 2026-11-09, ymsita: page 66 of 6,439 rows at limit 100 answered 204 with an empty body.
		vi.stubGlobal('fetch', vi.fn((url: string) => {
			const page = Number(new URL(url).searchParams.get('page'));
			return Promise.resolve(page === 1
				? jsonResponse(rdLinksByLimit.limit100.slice(0, 2), 200, { 'x-total-count': '200' })
				: new Response(null, { status: 204 }));
		}));
		await expect(findRealDebridUncached('token')).resolves.toEqual(new Set());
		await expect(listLibrary('rd', 'token')).resolves.toHaveLength(2);
	});
});

describe('links a provider keeps', () => {
	const item = (provider: 'rd' | 'ad' | 'tb') => ({ id: `${provider}:1`, provider, filename: 'Pack' }) as LibraryItem;
	it('names an archive of several files as one, and says so on the detail', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(rdArchived)));
		const links = await heldLinks('t', item('rd'));
		expect(links).toHaveLength((rdArchived as { links: string[] }).links.length);
		expect(links[0].name).toBe('Pack.rar');
		expect(links[0].url).toMatch(/^https:\/\/real-debrid\.com\/d\//);
		expect((await getLibraryDetail('rd', 't', 'rd:1')).notice).toMatch(/one archive/);
	});
	it('names each Real-Debrid link after its file', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(rdMovie)));
		expect((await heldLinks('t', item('rd')))[0].name).toMatch(/\.(mkv|mp4)$/);
		expect((await getLibraryDetail('rd', 't', 'rd:1')).notice).toBeUndefined();
	});
	it('reads AllDebrid files and refuses the rest', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(adFilesFixture)));
		for (const link of await heldLinks('t', item('ad'))) expect(link.url).toMatch(/^https:/);
		await expect(heldLinks('t', item('tb'))).rejects.toThrow('Only Real-Debrid');
	});
});

describe('what a provider holds', () => {
	const hash = (n: number) => n.toString(16).padStart(40, '0');
	const serve = (answers: (url: string, init: RequestInit) => unknown) => {
		const mock = vi.fn(async (url: string, init: RequestInit) => jsonResponse(answers(url, init)));
		vi.stubGlobal('fetch', mock);
		return mock;
	};
	it('asks TorBox 100 at a time and names malware', async () => {
		const mock = serve((url) => ({ success: true, data: url.includes(hash(0)) ? { [hash(1).toUpperCase()]: { files: [{ name: 'Film/Film.mkv', size: 9 }] }, [hash(2)]: { files: [{ name: 'The.Film.2025.1080p.WEB.h264-GRP.exe', size: 9 }] }, [hash(3)]: { files: [] } } : null }));
		expect(await cachedHashes('tb', 't', Array.from({ length: 101 }, (_, n) => hash(n)))).toEqual({ cached: [hash(1)], fakes: [hash(2)] });
		expect(mock).toHaveBeenCalledTimes(2);
	});
	it('names a program beside the video on TorBox, and still calls it cached', async () => {
		const [id, files] = Object.entries(programListings.real).find(([, all]) => all.some(({ path }) => path.endsWith('.vbs')))!;
		serve(() => ({ success: true, data: { [id]: { files: files.map(({ path, bytes }) => ({ name: path, size: bytes })) } } }));
		expect(await cachedHashes('tb', 't', [id])).toEqual({ cached: [id], fakes: [], programs: { [id]: 'Importante Leeme!.vbs' } });
	});
	it('reads Premiumize by position and refuses a list of another length', async () => {
		serve(() => ({ status: 'success', response: [false, true] }));
		expect((await cachedHashes('pm', 't', [hash(1), hash(2)])).cached).toEqual([hash(2)]);
		await expect(cachedHashes('pm', 't', [hash(1)])).rejects.toThrow('other releases');
	});
	it('reads Offcloud’s hits', async () => {
		const mock = serve(() => ({ cachedItems: [hash(2).toUpperCase()] }));
		expect((await cachedHashes('oc', 't', [hash(1), hash(2)])).cached).toEqual([hash(2)]);
		expect(JSON.parse(String(mock.mock.calls[0][1].body))).toEqual({ hashes: [hash(1), hash(2)] });
	});
});
