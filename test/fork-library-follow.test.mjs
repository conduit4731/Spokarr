// Fork: following the Audiobookshelf library (series continuations, radio plays skipped) and narrators
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spokarr-test-'));
process.env.DATA_DIR = dir;
process.env.AUDIBLE_REGION = 'us';
const { loadState, state } = await import('../src/store.mjs');
const { uncache } = await import('../src/util.mjs');
await loadState();
after(() => fs.rmSync(dir, { recursive: true, force: true }));
Object.assign(state.settings.abs, { url: 'http://abs.test', apiKey: 'k', libraryId: 'lib1' });

const product = (asin, title, { series, seq, author = 'Graham McNeill', narrator = 'Tom Jacobs', release = '2020-01-01', language = 'english' } = {}) => ({
  asin, title, language, authors: [{ name: author }], narrators: [{ name: narrator }], release_date: release,
  ...(series ? { series: [{ title: series, sequence: String(seq) }] } : {}),
});
const CATALOG = [
  product('B0HH43', 'Shattered Legions', { series: 'The Horus Heresy', seq: 43 }),
  product('B0HH44', 'Der Rote König', { series: 'The Horus Heresy', seq: 44 }),
  product('B0HH45', 'The Crimson Fist', { series: 'The Horus Heresy', seq: 45 }),
  product('B0HH46', 'Praetorian of Dorn', { series: 'The Horus Heresy', seq: 46, release: '2099-01-01' }),
  product('B0DDF1', 'Die drei ??? 230', { series: 'Die drei ???', seq: 230, author: 'Die drei ???' }),
  product('B0TJ01', 'Another reading', { narrator: 'Tom Jacobs', author: 'Someone' }),
  product('B0DUNE4', 'Der Gottkaiser des Wüstenplaneten', { series: 'Der Wüstenplanet', seq: 4, author: 'Frank Herbert' }),
  product('B0DUNE5', 'Die Ketzer des Wüstenplaneten', { series: 'Der Wüstenplanet', seq: 5, author: 'Frank Herbert' }),
];
let abs = [];
globalThis.fetch = async (u) => {
  const url = new URL(u);
  if (url.host === 'abs.test') return Response.json({ results: abs });
  const one = url.pathname.match(/\/catalog\/products\/([^/]+)$/);
  if (one) { const p = CATALOG.find((x) => x.asin === one[1]); return p ? Response.json({ product: p }) : new Response('{}', { status: 404 }); }
  const kw = (url.searchParams.get('keywords') || '').toLowerCase();
  const narrator = url.searchParams.get('narrator');
  const author = url.searchParams.get('author');
  const hits = CATALOG.filter((p) => (narrator ? p.narrators.some((n) => n.name === narrator)
    : author ? p.authors.some((a) => a.name === author)
      : (p.series || []).some((s) => s.title.toLowerCase().includes(kw))));
  return Response.json({ products: hits });
};
const item = (id, title, authorName, seriesName) => ({ id, path: `/data/${id}`, media: { numAudioFiles: 3, metadata: { title, authorName, seriesName } } });

const { follow, unfollow, syncLibraryFollows, runWatchJobs } = await import('../src/watch.mjs');
const owner = { id: 'o1', username: 'owner', role: 'admin', owner: true };
state.users.push(owner);

test('the library is followed: a series continues after its highest owned part, radio plays and exclusions are left out', async () => {
  abs = [
    item('a', 'Aufstieg des Horus', 'Warhammer 40k', 'The Horus Heresy #1'),
    item('b', 'Der Rote König', 'Graham McNeill', 'The Horus Heresy #44'),
    item('c', 'Folge 229', 'Die drei ???', 'Die drei ??? #229'),
    item('d', 'Eisenhorn 1', 'Dan Abnett', 'Eisenhorn #1'),
  ];
  state.settings.general.libraryFollow = true;
  state.settings.general.libraryFollowExclude = ['Eisenhorn'];
  uncache('');
  const added = await syncLibraryFollows({ force: true });
  const mine = state.follows.filter((f) => f.userId === owner.id);
  assert.equal(added, 1);
  assert.deepEqual(mine.map((f) => [f.kind, f.name, f.after]), [['series', 'The Horus Heresy', 44]]);

  // the next check reports the parts after 44, also the one already out (45) - not 43, a gap before it
  uncache('list:');
  await runWatchJobs();
  const hh = state.follows.find((f) => f.name === 'The Horus Heresy');
  assert.deepEqual(hh.found.map((b) => b.asin).sort(), ['B0HH45', 'B0HH46']);
});

test('a library follow dropped by hand is not followed again', async () => {
  const hh = state.follows.find((f) => f.name === 'The Horus Heresy');
  await unfollow(owner, hh.id);
  uncache('');
  assert.equal(await syncLibraryFollows({ force: true }), 0);
  assert.ok(!state.follows.some((f) => f.name === 'The Horus Heresy'));
});

test('authors are followed only when switched on, and only for books from now on', async () => {
  state.settings.general.libraryFollowAuthors = true;
  owner.libraryUnfollowed = [];
  uncache('');
  await syncLibraryFollows({ force: true });
  const names = state.follows.filter((f) => f.kind === 'author').map((f) => f.name).sort();
  // not "Die drei ???" (a radio play: the author is the series); Dan Abnett is in, only his series was excluded
  assert.deepEqual(names, ['Dan Abnett', 'Graham McNeill', 'Warhammer 40k']);
  const gm = state.follows.find((f) => f.name === 'Graham McNeill');
  assert.equal(gm.after, undefined);
  assert.equal(gm.found.length, 0);
});

test('a narrator can be followed like an author', async () => {
  const user = { id: 'u2', username: 'listener', role: 'user', permissions: { request: true } };
  state.users.push(user);
  uncache('list:');
  const f = await follow(user, { kind: 'narrator', name: 'Tom Jacobs' });
  assert.equal(f.kind, 'narrator');
  const stored = state.follows.find((x) => x.id === f.id);
  assert.ok(stored.seen.includes('B0TJ01')); // what is out today is known, not new
});

test('a book counts as owned when the library has its series part by the same author, whatever ASIN it carries', async () => {
  // Audiobookshelf matched the German reading to the English edition's ASIN
  abs = [item('rr3', 'Tag der Entscheidung', 'Pierce Brown', 'Red Rising #3')];
  abs[0].media.metadata.asin = 'B0ENGLISH';
  uncache('');
  await (await import('../src/abs.mjs')).absItems({ fresh: true }); // replace the list the earlier tests left
  const { statusResolver } = await import('../src/requests.mjs');
  const status = await statusResolver({ strict: true });
  const book = (seq, series = 'Red Rising') => ({ asin: 'B0GERMAN', title: 'Morning Star', authors: ['Pierce Brown'], series: [{ title: series, seq }] });
  assert.equal(status(book('3'))?.state, 'available');
  assert.equal(status(book('4')), null);
  assert.equal(status(book('3', 'Other Saga')), null);
});

test("a library series is followed under Audible's name and numbering, read from an owned book's ASIN", async () => {
  abs = [item('dune4', 'Der Gottkaiser des Wüstenplaneten', 'Frank Herbert', 'Dune #4')];
  abs[0].media.metadata.asin = 'B0DUNE4';
  state.settings.general.libraryFollowAuthors = false;
  uncache('');
  await (await import('../src/abs.mjs')).absItems({ fresh: true });
  await syncLibraryFollows({ force: true });
  const f = state.follows.find((x) => x.libraryKey === 'dune');
  assert.equal(f?.name, 'Der Wüstenplanet');
  assert.equal(f.after, 4);
  uncache('list:');
  await runWatchJobs();
  assert.deepEqual(state.follows.find((x) => x.id === f.id).found.map((b) => b.asin), ['B0DUNE5']);
});

test('a list book only out in English waits for the German edition, found by series part, not title', async () => {
  state.settings.general.contentLanguage = 'german';
  CATALOG.push(product('B0MSTAR', 'Morning Star', { series: 'Red Rising', seq: 3, author: 'Pierce Brown' }));
  const reader = { id: 'u3', username: 'sg', role: 'user', permissions: { request: true } };
  state.users.push(reader);
  const { importGoodreads, resolveLists } = await import('../src/watch.mjs');
  await importGoodreads(reader, [{ id: 'sg:1', title: 'Morning Star', author: 'Pierce Brown' }], 'storygraph');
  uncache('');
  await resolveLists();
  const x = state.lists.find((y) => y.userId === reader.id);
  assert.equal(x.asin, null);
  assert.equal(x.waiting?.asin, 'B0MSTAR');

  // the German edition comes out under another title
  CATALOG.push(product('B0TAGDE', 'Tag der Entscheidung', { series: 'Red Rising', seq: 3, author: 'Pierce Brown', language: 'german' }));
  x.checkedAt = new Date(Date.now() - 2 * 86400e3).toISOString();
  uncache('');
  await resolveLists();
  assert.equal(x.asin, 'B0TAGDE');
  assert.equal(x.waiting, undefined);
  state.settings.general.contentLanguage = '';
});

test('StoryGraph export rows: to-read and currently reading, first author', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'spokarr-sg-'));
  fs.mkdirSync(path.join(sandbox, 'pages'));
  fs.writeFileSync(path.join(sandbox, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(sandbox, 'i18n.js'), 'export const t = (k) => k;');
  fs.writeFileSync(path.join(sandbox, 'session.js'), 'export const can = () => true, isAdmin = () => true;');
  fs.writeFileSync(path.join(sandbox, 'lib.js'), "export const api = 0, busy = 0, card = 0, date = 0, del = 0, empty = 0, errText = 0, esc = 0, icon = {}, post = 0, since = 0, toast = 0, view = 0;");
  fs.writeFileSync(path.join(sandbox, 'pages/library.js'), 'export const libraryTab = 0, booksTab = 0;');
  fs.copyFileSync(new URL('../public/pages/lists.js', import.meta.url), path.join(sandbox, 'pages/lists.js'));
  const { storygraphRows } = await import(path.join(sandbox, 'pages/lists.js'));
  const csv = 'Title,Authors,Contributors,ISBN/UID,Format,Read Status\n'
    + 'Morning Star,"Pierce Brown, Someone",,9780345539847,audio,to-read\n'
    + 'Done Book,Ann,,123,audio,read\n'
    + 'Now,Bob,,,digital,currently-reading\n';
  assert.deepEqual(storygraphRows(csv), [
    { id: 'sg:9780345539847', title: 'Morning Star', author: 'Pierce Brown', isbn: '9780345539847' },
    { id: undefined, title: 'Now', author: 'Bob', isbn: '' },
  ]);
  fs.rmSync(sandbox, { recursive: true, force: true });
});

test("a library series without an ASIN finds Audible's name without the article", async () => {
  CATALOG.push(product('B0HDR1', 'Die Gefährten', { series: 'Herr der Ringe', seq: 1, author: 'J.R.R. Tolkien', language: 'english' }));
  const { seriesByName } = await import('../src/watch.mjs');
  uncache('');
  assert.equal(await seriesByName('Der Herr der Ringe', 'J.R.R. Tolkien'), 'Herr der Ringe');
  assert.equal(await seriesByName('Ganz anders', 'J.R.R. Tolkien'), null);
});

test('the tick on a library series follows it under the Audible name and unticking keeps it unfollowed', async () => {
  const { followLibrarySeries } = await import('../src/watch.mjs');
  const me = { id: 'u4', username: 'tick', role: 'user', permissions: { request: true } };
  state.users.push(me);
  abs = [item('dune4', 'Der Gottkaiser des Wüstenplaneten', 'Frank Herbert', 'Dune #4')];
  abs[0].media.metadata.asin = 'B0DUNE4';
  uncache('');
  await (await import('../src/abs.mjs')).absItems({ fresh: true });
  assert.deepEqual(await followLibrarySeries(me, 'dune', true), { following: true, name: 'Der Wüstenplanet' });
  assert.equal(state.follows.find((f) => f.userId === me.id)?.libraryKey, 'dune');
  assert.deepEqual(await followLibrarySeries(me, 'dune', false), { following: false });
  assert.ok(!state.follows.some((f) => f.userId === me.id));
  assert.equal(me.libraryUnfollowed?.[0]?.key, 'dune');
});

test('a downloaded part goes into its series folder as "NN - Title" under the library series name', async () => {
  const { librarySlot, partLabel } = await import('../src/library.mjs');
  const { seriesKey } = await import('../src/util.mjs');
  state.settings.abs.libraryMount = '/data/media/music';
  abs = [{ id: 'bg1', path: '/data/media/music/John Gwynne/Die Saga der Blutgeschworenen/01 - Nordnacht', media: { numAudioFiles: 3, metadata: { title: 'Nordnacht', authorName: 'John Gwynne', seriesName: 'Die Saga der Blutgeschworenen #1' } } },
    { id: 'hr1', path: '/data/media/music/J.R.R. Tolkien/Der Herr der Ringe/01 - Die Gefährten', media: { numAudioFiles: 3, metadata: { title: 'Die Gefährten', authorName: 'J.R.R. Tolkien', seriesName: 'Der Herr der Ringe #1' } } }];
  uncache('');
  await (await import('../src/abs.mjs')).absItems({ fresh: true });
  state.follows.push({ id: 'bgf', userId: owner.id, kind: 'series', name: 'Die Blutgeschworenen', libraryKey: seriesKey('Die Saga der Blutgeschworenen'), libraryOffset: 0, seen: [], found: [] });
  assert.deepEqual(await librarySlot({ series: [{ title: 'Die Blutgeschworenen', seq: '3' }] }, 'John Gwynne'),
    { name: 'Die Saga der Blutgeschworenen', seq: 3, folder: ['John Gwynne', 'Die Saga der Blutgeschworenen'], label: '03', audibleTitle: 'Die Blutgeschworenen' });
  // not followed: matched by name without the article
  const lotr = await librarySlot({ series: [{ title: 'Herr der Ringe', seq: '2' }] }, 'J.R.R. Tolkien');
  assert.deepEqual([lotr.name, lotr.folder, lotr.label], ['Der Herr der Ringe', ['J.R.R. Tolkien', 'Der Herr der Ringe'], '02']);
  // a series the library does not have yet: Author/Series
  assert.deepEqual((await librarySlot({ series: [{ title: 'New Saga', seq: '5.2' }] }, 'Ann')).folder, ['Ann', 'New Saga']);
  assert.equal(partLabel(5.2), '05.2');
  assert.equal(await librarySlot({ series: [] }, 'Ann'), null);
});
