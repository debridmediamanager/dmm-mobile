import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-secure-store', () => ({}));
vi.mock('expo-file-system', () => import('./test/fakeFiles'));

import { addRuns } from './addRuns';
import { gone } from './addTurns';
import { openBook } from './bookProviders';
import { AccountRefused, bookOutcome, BookMismatch, downloadBook, fetchBookCounts, groupCopies, searchBooks, sourceName, sourceOrder, type BookDownload, type BookProvider, type BookResult, type Send } from './books';
import { whileSame } from './dmmCall';
import { addMagnet, ProviderApiError } from './providerApi';
import { saveChecked } from './saveFiles';
import { Directory, faults, resetDisk } from './test/fakeFiles';
import { findOpenPdf, parseDoi } from './web/services/books/doi';

const raw = (name: string) => readFileSync(new URL(`./test/fixtures/${name}`, import.meta.url));
// Captured by DMM web on 2026-12-23 from one live collection each; ids, links and hashes replaced.
const ad = JSON.parse(raw('dmm-books-ad-tar-2026-12-23.json').toString());
const tar = JSON.parse(raw('dmm-books-rd-tar-2026-12-23.json').toString());
const multi = JSON.parse(raw('dmm-books-rd-multifile-2026-12-23.json').toString());
const rarHead = new Uint8Array(raw('rd-1402000.rar.first-2026-12-23.bin'));

const MD5 = 'a'.repeat(32);
const book = (id: number, providers: BookProvider[], over: Partial<BookResult> = {}): BookResult => ({ md5: MD5, id, title: 'Emma', author: 'Jane Austen', year: '1815', ext: 'epub', language: 'en', size: 10, collection: 'libgen', providers, ...over });
const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) => ({ status, headers: { get: (name: string) => headers[name] ?? null }, json: async () => body, body });

afterEach(() => {
	resetDisk();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('the catalogue', () => {
	it('reads the counts and searches with the sponsorship', async () => {
		const counts = JSON.parse(raw('dmm-books-counts-2026-12-26.json').toString());
		expect((await fetchBookCounts(async () => reply(counts))).ebook.total).toBe(4092509);
		const calls: unknown[] = [];
		await searchBooks('audio', 'a & b', 2, 'tok', async (url, init) => (calls.push([url, init]), reply({ results: [], hasMore: false })));
		expect(calls).toEqual([['https://debridmediamanager.com/api/books/search?q=a%20%26%20b&page=2&kind=audio', { headers: { 'x-dmm-sponsor': 'tok' } }]]);
		await expect(searchBooks('ebook', 'x', 0, 't', async () => reply({ error: 'Too many searches, wait a minute' }, 429))).rejects.toThrow('wait a minute');
	});
	it('puts copies of one file together and falls back from the chosen source', () => {
		const [group, other] = groupCopies([book(1, ['rd', 'tb']), book(2, ['tb', 'pm']), book(3, [], { size: 11 })]);
		expect(group.sources.map(sourceName)).toEqual(['Real-Debrid', 'TorBox', 'TorBox 2', 'Premiumize']);
		expect(other.sources).toEqual([]);
		expect(sourceOrder(group.sources, group.sources[2]).map(sourceName)).toEqual(['TorBox 2', 'TorBox', 'Premiumize', 'Real-Debrid']);
	});
	it('finds an open PDF of a DOI only', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => new Response(raw('openalex-joss-00024-2026-12-23.json').toString())));
		expect(parseDoi('emma')).toBeNull();
		expect((await findOpenPdf(parseDoi('https://doi.org/10.21105/joss.00024')!))?.hostname).toBe('joss.theoj.org');
	});
});

describe('downloading a book', () => {
	const ranges = [{ url: 'https://cdn.example/x', start: 5, end: 14 }];
	const setup = (send: Send, over: Partial<BookDownload> = {}) => {
		const saved: string[] = [];
		const filled: unknown[] = [];
		const deps: BookDownload = {
			sponsorToken: 'sponsor',
			token: async (provider) => `${provider}-token`,
			read: async () => new Uint8Array(),
			save: async (name, fill, check) => {
				await fill({ ranges: async (list) => void filled.push(list), body: async () => void filled.push('body') });
				check(10, MD5.toUpperCase());
				saved.push(name);
			},
			warn: () => undefined,
			send,
			...over,
		};
		return { deps, saved, filled };
	};
	const { sources } = groupCopies([book(1, ['tb', 'pm', 'rd'])])[0];
	const all = () => true;

	it('sends no login to a DMM server chosen while the provider was read', async () => {
		let same = true;
		const sent = vi.fn(async () => reply({ kind: 'ranges', ranges, filename: 'Emma.epub' }));
		const { deps } = setup(whileSame(() => same, sent as Send), { save: async (_name, fill) => fill({ ranges: async () => { same = false; throw new Error('gone'); }, body: async () => undefined }) });
		await expect(downloadBook(sources, sources[0], all, deps)).rejects.toThrow('server changed');
		expect(sent).toHaveBeenCalledTimes(1);
	});
	it('reads the ranges DMM found with the provider’s own login', async () => {
		const calls: { headers?: Record<string, string>; body?: string }[] = [];
		const { deps, saved, filled } = setup(async (_url, init) => (calls.push(init!), reply({ kind: 'ranges', ranges, filename: 'Emma.epub' })));
		expect(await downloadBook(sources, sources[0], all, deps)).toEqual({ name: 'Emma.epub', refusals: [] });
		expect(calls[0].headers).toMatchObject({ 'x-dmm-sponsor': 'sponsor', authorization: 'Bearer tb-token' });
		expect(JSON.parse(calls[0].body!)).toEqual({ id: 1, md5: MD5, provider: 'tb', stream: false });
		expect([saved, filled]).toEqual([['Emma.epub'], [ranges]]);
	});
	it('never sends DMM a Real-Debrid login, and releases the collection after the last read', async () => {
		const order: string[] = [];
		const headers: Record<string, string>[] = [];
		const record = { md5: MD5, id: 1, btih: 'b'.repeat(40), path: 'x/Emma.epub', member: null, memberOffset: null, size: 10, title: 'Emma', author: '', ext: 'epub' };
		const { deps } = setup(async (_url, init) => (headers.push(init!.headers!), reply({ kind: 'local', book: record })), {
			open: async () => ({ span: { parts: [{ url: 'u', size: 10 }], start: 0, length: 10 }, release: async () => void order.push('release') }),
		});
		const save = deps.save;
		deps.save = async (...args) => (await save(...args), void order.push('saved'));
		expect((await downloadBook(sources, sources[2], all, deps)).name).toBe('Emma.epub');
		expect(headers[0].authorization).toBeUndefined();
		expect(order).toEqual(['saved', 'release']);
	});
	it('goes through DMM only for what could not be read', async () => {
		const asked: boolean[] = [];
		const send: Send = async (_url, init) => {
			const { stream } = JSON.parse(init!.body!);
			asked.push(stream);
			return stream ? reply('', 200, { 'content-disposition': "attachment; filename=\"E.epub\"; filename*=UTF-8''%C3%89.epub" }) : reply({ kind: 'ranges', ranges, filename: 'Emma.epub' });
		};
		const { deps } = setup(send);
		const save = deps.save;
		deps.save = (name, fill, check) => save(name, (write) => fill({ ...write, ranges: async () => Promise.reject(new Error('403')) }), check);
		expect((await downloadBook(sources, sources[0], (provider) => provider === 'tb', deps)).name).toBe('É.epub');
		expect(asked).toEqual([false, true]);
	});
	it('refuses a file that is not this book without asking for it again, then tries the next source', async () => {
		const asked: string[] = [];
		const { deps } = setup(async (_url, init) => {
			const { provider, stream } = JSON.parse(init!.body!);
			asked.push(`${provider}${stream ? ' stream' : ''}`);
			return reply({ kind: 'ranges', ranges, filename: 'Emma.epub' });
		});
		deps.save = async (_name, _fill, check) => check(10, 'b'.repeat(32));
		await expect(downloadBook(sources, sources[0], (provider) => provider !== 'rd', deps)).rejects.toThrow(/No source worked[^]*Nothing was saved/);
		expect(asked).toEqual(['tb', 'pm']);
		expect(new BookMismatch().message).toContain('Nothing was saved');
	});
	it('asks for nothing more once stopped', async () => {
		const asked: boolean[] = [];
		const stop = new AbortController();
		const { deps } = setup(async (_url, init) => (asked.push(JSON.parse(init!.body!).stream), reply({ kind: 'ranges', ranges, filename: 'Emma.epub' })), { signal: stop.signal });
		const save = deps.save;
		deps.save = (name, fill, check) => save(name, (write) => fill({ ...write, ranges: async () => (stop.abort(), Promise.reject(new Error('Aborted'))) }), check);
		await expect(downloadBook(sources, sources[0], all, deps)).rejects.toThrow();
		expect(asked).toEqual([false]);
	});
	it('adds no collection once stopped while DMM was asked for the book', async () => {
		const stop = new AbortController();
		const record = { md5: MD5, id: 1, btih: 'b'.repeat(40), path: 'x/Emma.epub', member: null, memberOffset: null, size: 10, title: 'Emma', author: '', ext: 'epub' };
		const open = vi.fn(async () => ({ span: { parts: [{ url: 'u', size: 10 }], start: 0, length: 10 }, release: async () => undefined }));
		const { deps } = setup(async () => (stop.abort(), reply({ kind: 'local', book: record })), { open, signal: stop.signal });
		await expect(downloadBook(sources, sources[2], all, deps)).rejects.toThrow('Stopped');
		expect(open).not.toHaveBeenCalled();
	});
	it('names a collection left behind however the download ended', async () => {
		const stop = new AbortController();
		const left = 'Check your AllDebrid library: this book’s collection may still be there.';
		expect(await bookOutcome(Promise.resolve({ name: 'Emma.epub', refusals: ['TorBox refused your login.'] }), ['ad'], stop.signal)).toEqual(['Saved', `Emma.epub\nTorBox refused your login.\n${left}`]);
		expect(await bookOutcome(Promise.reject(new Error('No source worked.')), ['ad'], stop.signal)).toEqual(['Not saved', `No source worked.\n${left}`]);
		stop.abort();
		expect(await bookOutcome(Promise.reject(new Error('Stopped')), ['ad'], stop.signal)).toEqual(['Stopped', left]);
		expect(await bookOutcome(Promise.reject(new Error('Stopped')), [], stop.signal)).toBeNull();
	});
	it.each(['writeBytes', 'copy'] as const)('asks no other source when this device cannot store the book (%s)', async (method) => {
		faults[method] = new Error('write failed: ENOSPC (No space left on device)');
		const whole = () => new Response(new Uint8Array(10), { status: 206 });
		vi.stubGlobal('fetch', vi.fn(async () => whole()));
		const asked: string[] = [];
		const { deps } = setup(async (_url, init) => {
			const { provider, stream } = JSON.parse(init!.body!);
			asked.push(`${provider}${stream ? ' stream' : ''}`);
			return stream ? { ...reply(''), body: whole().body } : reply({ kind: 'ranges', ranges, filename: 'Emma.epub' });
		});
		deps.save = (name, fill, check) => saveChecked(new Directory('picked') as never, name, fill as Parameters<typeof saveChecked>[2], (size) => check(size, MD5));
		await expect(downloadBook(sources, sources[0], (provider) => provider !== 'rd', deps)).rejects.toThrow('No space left');
		expect(asked).toEqual(['tb']);
	});
	it('stops at DMM’s own no, and skips a provider that refused the login', async () => {
		const no = setup(async () => reply({ error: 'This sponsorship has ended' }, 401));
		await expect(downloadBook(sources, sources[0], all, no.deps)).rejects.toThrow('This sponsorship has ended');
		const two = groupCopies([book(1, ['tb']), book(2, ['tb', 'pm'])])[0].sources;
		const asked: string[] = [];
		const some = setup(async (_url, init) => {
			const { provider, id } = JSON.parse(init!.body!);
			asked.push(`${provider}${id}`);
			return provider === 'tb' ? reply({ error: 'TorBox refused your login. Log in again.', accountRefused: true }, 401) : reply({ kind: 'ranges', ranges, filename: 'Emma.epub' });
		});
		expect(await downloadBook(two, two[0], all, some.deps)).toEqual({ name: 'Emma.epub', refusals: ['TorBox refused your login. Log in again.'] });
		expect(asked).toEqual(['tb1', 'pm2']);
		expect(new AccountRefused('x')).toBeInstanceOf(Error);
	});
});

/** The provider, one answer per endpoint; `calls` keeps the order. */
const provider = (answers: Record<string, (form: URLSearchParams) => unknown>) => {
	const calls: string[] = [];
	vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
		const path = url.split(/\/(?:1\.0|v4\.1)\//)[1];
		calls.push(init.method === 'DELETE' ? `DELETE ${path}` : path);
		const answer = answers[path]?.(new URLSearchParams(String(init.body ?? '')));
		if (answer instanceof Response) return answer;
		return answer === undefined ? new Response(null, { status: 204 }) : Response.json(answer);
	}));
	return calls;
};
const noWait = async () => undefined;
const record = (over: object) => ({ md5: MD5, id: 1, btih: 'a'.repeat(40), path: '', member: null, memberOffset: null, size: 0, title: 'Emma', author: '', ext: '', ...over });

describe('Real-Debrid collections', () => {
	const rd = (info: () => unknown, unrestrict: object) =>
		provider({ 'torrents/addMagnet': () => ({ id: 'example' }), 'torrents/info/example': info, 'unrestrict/link': () => ({ ...unrestrict, download: 'https://cdn.example/f' }) });
	const tarBook = record({ path: tar.listing.filename, member: 'tar', memberOffset: 74169643008, size: 475470 });

	it('waits out a new id, selects every file and deletes only that id, once', async () => {
		const states = [new Response('{}', { status: 404 }), { ...tar.listing, status: 'waiting_files_selection', links: [] }, tar.listing];
		const calls = rd(() => states.shift(), tar.unrestrict);
		const opened = await openBook('rd', 't', tarBook, vi.fn(), vi.fn(), noWait);
		expect(opened.span).toEqual({ parts: [{ url: 'https://cdn.example/f', size: tar.listing.bytes }], start: 0, length: tar.listing.bytes });
		expect(calls).toEqual(['torrents/addMagnet', 'torrents/info/example', 'torrents/info/example', 'torrents/selectFiles/example', 'torrents/info/example', 'unrestrict/link']);
		await Promise.all([opened.release(), opened.release()]);
		expect(calls.slice(6)).toEqual(['DELETE torrents/delete/example']);
	});
	it('finds a file inside the RAR Real-Debrid packs a collection into', async () => {
		rd(() => multi.listing, multi.unrestrict);
		const read = vi.fn(async (_url: string, start: number, end: number) => rarHead.subarray(start, end + 1));
		const opened = await openBook('rd', 't', record({ path: '1402000/f4c04f9484d6b3d3377c3ed42a495d00', size: 812207 }), read, vi.fn(), noWait);
		expect(opened.span).toMatchObject({ start: 89, length: 812207 });
	});
	it('takes a collection it no longer caches out again', async () => {
		const calls = rd(() => ({ ...tar.listing, status: 'downloading', links: [] }), tar.unrestrict);
		await expect(openBook('rd', 't', tarBook, vi.fn(), vi.fn(), noWait)).rejects.toThrow('no longer has this collection');
		expect(calls.at(-1)).toBe('DELETE torrents/delete/example');
	});
	it('goes no further once stopped, and takes out what it had added', async () => {
		const stop = new AbortController();
		const calls = rd(() => (stop.abort(), tar.listing), tar.unrestrict);
		await expect(openBook('rd', 't', tarBook, vi.fn(), vi.fn(), noWait, stop.signal)).rejects.toThrow('Stopped');
		expect(calls).toEqual(['torrents/addMagnet', 'torrents/info/example', 'DELETE torrents/delete/example']);
	});
	it('keeps the failure code of a refused login', async () => {
		provider({ 'torrents/addMagnet': () => new Response('{"error":"bad_token"}', { status: 401 }) });
		await expect(openBook('rd', 't', tarBook, vi.fn(), vi.fn(), noWait)).rejects.toMatchObject({ code: 'bad_token' } satisfies Partial<ProviderApiError>);
	});
});

describe('AllDebrid collections', () => {
	const adBook = record({ btih: ad.upload.hash, path: ad.status.filename, member: 'tar', memberOffset: 0, size: 5 });
	const setup = (before: object[], after: object, upload = ad.upload, on: (path: string) => void = () => undefined) => {
		vi.useFakeTimers({ now: ad.status.uploadDate * 1000 });
		let rows = before;
		const ok = (data: unknown) => ({ status: 'success', data });
		return provider({
			'magnet/status': () => (on('status'), ok({ magnets: rows })),
			'magnet/upload': () => (on('upload'), (rows = [after]), ok({ magnets: [upload] })),
			'magnet/files': () => (on('files'), ok(ad.files)),
			'link/unlock': () => ok(ad.unlock),
			'magnet/delete': () => ((rows = []), ok({ message: 'OK' })),
		});
	};
	it('removes a collection it added after the last read, once', async () => {
		const calls = setup([], ad.status);
		const opened = await openBook('ad', 't', adBook, vi.fn(), vi.fn());
		expect(opened.span).toMatchObject({ start: 0, length: ad.unlock.filesize });
		expect(calls).not.toContain('magnet/delete');
		await Promise.all([opened.release(), opened.release()]);
		expect(calls.filter((call) => call === 'magnet/delete')).toHaveLength(1);
	});
	it.each([['status', ['magnet/status']], ['upload', ['magnet/status', 'magnet/upload', 'magnet/status', 'magnet/status', 'magnet/delete']], ['files', ['magnet/status', 'magnet/upload', 'magnet/status', 'magnet/files', 'magnet/status', 'magnet/delete']]])('goes no further once stopped during %s, and takes out what it had added', async (during, expected) => {
		const stop = new AbortController();
		const calls = setup([], ad.status, ad.upload, (path) => path === during && stop.abort());
		await expect(openBook('ad', 't', adBook, vi.fn(), vi.fn(), noWait, stop.signal)).rejects.toThrow('Stopped');
		expect(calls).toEqual(expected);
	});
	it('uses a collection the library holds and never deletes it', async () => {
		const calls = setup([ad.status], ad.status);
		await (await openBook('ad', 't', adBook, vi.fn(), vi.fn())).release();
		expect(calls).toEqual(['magnet/status', 'magnet/files', 'link/unlock']);
	});
	it('leaves a collection the user adds by hand while its book is read, and says so', async () => {
		const warn = vi.fn();
		const calls = setup([], ad.status);
		const opened = await openBook('ad', 't', adBook, vi.fn(), warn);
		await addMagnet('ad', 't', `magnet:?xt=urn:btih:${ad.upload.hash}`);
		await opened.release();
		expect(calls).not.toContain('magnet/delete');
		expect(warn).toHaveBeenCalled();
		// The person's delete of it, for the tests after this one.
		gone(`ad:${ad.upload.id}`);
	});
	it('takes a collection out only once the last of its books is read', async () => {
		const calls = setup([], ad.status);
		const [first, second] = [await openBook('ad', 't', adBook, vi.fn(), vi.fn()), await openBook('ad', 't', adBook, vi.fn(), vi.fn())];
		await first.release();
		expect(calls).not.toContain('magnet/delete');
		await second.release();
		expect(calls.filter((call) => call === 'magnet/delete')).toHaveLength(1);
	});
	it('leaves a row it cannot prove is its own, and says so', async () => {
		const warn = vi.fn();
		const calls = setup([], { ...ad.status, uploadDate: ad.status.uploadDate - 60 });
		await (await openBook('ad', 't', adBook, vi.fn(), warn)).release();
		expect(warn).toHaveBeenCalled();
		expect(calls).not.toContain('magnet/delete');
	});
	/** An add under way on the service, until it is let go. */
	const busy = (service: 'rd' | 'ad') => {
		let finish!: () => void;
		const adding = addRuns.single(service, () => new Promise<void>((resolve) => (finish = resolve)));
		return () => (finish(), adding);
	};
	const settled = async () => { for (let turn = 0; turn < 50; turn++) await Promise.resolve(); };
	it.each([['rd', 'torrents/addMagnet'], ['ad', 'magnet/status']] as const)('waits for the add under way on %s, and sends nothing for an account left meanwhile', async (service, first) => {
		const calls = service === 'ad' ? setup([], ad.status) : provider({ 'torrents/addMagnet': () => new Response('{"error":"bad_token"}', { status: 401 }) });
		let same = true;
		const open = () => openBook(service, 't', adBook, vi.fn(), vi.fn(), noWait, undefined, () => same).then((opened) => opened.release(), (error: Error) => error.message);
		await settled();
		let finish = busy(service);
		let opening = open();
		await settled();
		expect(calls).toEqual([]);
		await finish();
		await opening;
		expect(calls[0]).toBe(first);
		calls.length = 0;
		finish = busy(service);
		opening = open();
		await settled();
		same = false;
		await finish();
		expect(await opening).toContain('changed');
		expect(calls).toEqual([]);
	});
	it('uploads nothing when the account is left while its library is listed', async () => {
		let same = true;
		const calls = setup([], ad.status, ad.upload, (path) => path === 'status' && (same = false));
		await expect(openBook('ad', 't', adBook, vi.fn(), vi.fn(), noWait, undefined, () => same)).rejects.toThrow('changed');
		expect(calls).toEqual(['magnet/status']);
	});
	it('comes to an end beside adds of its own collection', async () => {
		const calls = setup([], ad.status);
		const pressed = () => addRuns.single('ad', () => addMagnet('ad', 't', `magnet:?xt=urn:btih:${ad.upload.hash}`));
		await Promise.all([pressed(), openBook('ad', 't', adBook, vi.fn(), vi.fn()).then(async (opened) => (await Promise.all([pressed(), opened.release()]))), pressed()]);
		expect(calls).not.toContain('magnet/delete');
		gone(`ad:${ad.upload.id}`);
	});
	it('removes an uncached add', async () => {
		const calls = setup([], ad.status, { ...ad.upload, ready: false });
		await expect(openBook('ad', 't', adBook, vi.fn(), vi.fn())).rejects.toThrow('no longer has this collection');
		expect(calls.at(-1)).toBe('magnet/delete');
	});
});
