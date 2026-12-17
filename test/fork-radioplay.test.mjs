// Fork: radio plays (Hörspiele) - release names, picking, gaps, radio play or audiobook per series
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spokarr-test-'));
process.env.DATA_DIR = path.join(dir, 'data');
process.env.LIBRARY_DIR = path.join(dir, 'lib');
const { loadState, state } = await import('../src/store.mjs');
await loadState();
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const { parseEpisode, pickReleases, gapsOf, ownedEpisodes } = await import('../src/radioplay.mjs');

test('episode numbers and titles from release names, like the gap finder', () => {
  assert.deepEqual(parseEpisode('Gruselkabinett', 'Gruselkabinett - Folge 161 Heimflug-Audiobook-WEB-DE-2020-AUDiAL-xpost'), { n: '161', title: 'Heimflug' });
  assert.deepEqual(parseEpisode('Gruselkabinett', 'Gruselkabinett - 30 - Der Vampir (2008) MP3'), { n: '30', title: 'Der Vampir' });
  assert.equal(parseEpisode('Tony Ballard', 'Tony.Ballard-F84').n, '84');
  assert.equal(parseEpisode('Tony Ballard', 'Daemonenhasser Tony Ballard-56').n, '56');
  assert.equal(parseEpisode('Planet Eden', 'Andreas Masuth - Planet Eden - Teil 3').n, '3');
  assert.deepEqual(parseEpisode('Planet Eden', 'Planet Eden [Teil 6]'), { n: '6', title: 'Teil 6' });
  assert.equal(parseEpisode('Dorian Hunter', 'Dorian Hunter - Dorian Hunter 20: Die Teufelsbrut').n, '20');
  assert.equal(parseEpisode('Mord in Serie', 'Mord in Serie 35.1 - Teil eins').n, '35.1');
  assert.equal(parseEpisode('Gruselkabinett', 'Gruselkabinett-Folge 28 Der Gloeckner von Notre Dame (Folge 1 von 2)-16BIT-WEB-FLAC-2008-WALKMAN').n, '28');
  assert.equal(parseEpisode('Geister-Schocker', '01. Geister-schocker - Teil 1 - Folge 99_ Im Taumel des Irrsinns').n, '99');
  // packs, side series and other series are not episodes
  assert.equal(parseEpisode('Gruselkabinett', 'Gruselkabinett Folge 1-10 Sammelbox'), null);
  assert.equal(parseEpisode('John Sinclair', 'John Sinclair Classics - Folge 12'), null);
  assert.equal(parseEpisode('Murder Tales', 'Horror Tales - Folge 3'), null);
  assert.equal(parseEpisode('Murder Tales', '(01/12) Murder Tales.par2'), null);
});

test('per episode the largest non-FLAC release; outliers and tried releases are left out', () => {
  const r = (title, mb) => ({ title, size: mb * 1e6, downloadUrl: 'http://x/' + encodeURIComponent(title) });
  const picked = pickReleases('Murder Tales', [
    r('Murder Tales - Folge 14 Eins MP3', 80), r('Murder Tales - Folge 14 Eins FLAC', 300), r('Murder Tales - Folge 14 Eins klein', 60),
    r('Murder Tales - Folge 15 Zwei', 90), r('Murder Tales - Folge 16 Drei', 900), // 900 MB: a pack under one name
    r('Murder Tales - Folge 17 Vier', 85),
  ], new Set(['Murder Tales|17|Murder Tales - Folge 17 Vier']));
  assert.deepEqual(picked.map((x) => [x.n, x.release]), [['14', 'Murder Tales - Folge 14 Eins MP3'], ['15', 'Murder Tales - Folge 15 Zwei']]);
});

test('owned episodes and gaps from the series folder', async () => {
  const d = path.join(process.env.LIBRARY_DIR, 'Murder Tales', 'Murder Tales');
  for (const x of ['01 - A', '02 - B', '05 - E', '06.1 - F1', '08 - H']) fs.mkdirSync(path.join(d, x), { recursive: true });
  const owned = await ownedEpisodes(['Murder Tales', 'Murder Tales']);
  assert.deepEqual(gapsOf(owned), [3, 4, 7]); // 6 counts through 6.1
});

test('radio play or audiobook: guessed from the folders, set by hand wins, a switch ends the other follow', async () => {
  const { autoKind, seriesKindOf } = await import('../src/library.mjs');
  assert.equal(autoKind({ key: 'murder tales', dir: ['Murder Tales', 'Murder Tales'], authors: [] }), 'radio');
  assert.equal(autoKind({ key: 'john sinclair', dir: ['Jason Dark', 'John Sinclair'], authors: ['Jason Dark'] }), 'book');
  assert.equal(autoKind({ key: 'murder tales', dir: ['X', 'Murder Tales'], authors: ['Murder Tales'] }), 'radio');

  Object.assign(state.settings.abs, { url: 'http://abs.test', apiKey: 'k', libraryId: 'lib1', libraryMount: '/abs' });
  globalThis.fetch = async () => Response.json({ results: [
    { id: 'js1', path: '/abs/Jason Dark/John Sinclair/197 - Folge', media: { numAudioFiles: 1, metadata: { title: 'Folge 197', authorName: 'Jason Dark', seriesName: 'John Sinclair #197' } } },
  ] });
  const { setSeriesKind } = await import('../src/watch.mjs');
  const { seriesKey } = await import('../src/util.mjs');
  const key = seriesKey('John Sinclair');
  state.follows.push({ id: 'f1', userId: 'o', kind: 'series', name: 'John Sinclair-Hörspiel', libraryKey: key, seen: [], found: [] });
  await setSeriesKind(key, 'radio', 'John Sinclair');
  assert.equal(seriesKindOf({ key, dir: ['Jason Dark', 'John Sinclair'], authors: ['Jason Dark'] }), 'radio');
  assert.ok(!state.follows.some((f) => f.id === 'f1'), 'the Audible follow of a radio play ends');
  state.follows.push({ id: 'f2', userId: 'o', kind: 'radio', name: 'John Sinclair', libraryKey: key });
  await setSeriesKind(key, '', ''); // back to the guess: an audiobook by Jason Dark
  assert.equal(state.settings.general.seriesKinds[key], undefined);
  assert.ok(!state.follows.some((f) => f.id === 'f2'), 'the radio play follow ends');
});

test('one episode by hand: only its releases, the automatic pick marked, the picked one to SABnzbd', async () => {
  const { episodeReleases, grabEpisode } = await import('../src/radioplay.mjs');
  Object.assign(state.settings.prowlarr, { url: 'http://prowlarr.test', apiKey: 'p' });
  Object.assign(state.settings.sab, { url: 'http://sab.test', apiKey: 's' });
  const added = [];
  globalThis.fetch = async (u) => {
    const url = new URL(u);
    if (url.host === 'prowlarr.test') return Response.json([
      { guid: 'a', title: 'Tony Ballard - Folge 50 Der Hexer', size: 90e6, downloadUrl: 'http://dl/a', indexer: 'X' },
      { guid: 'b', title: 'Tony Ballard - Folge 50 Der Hexer FLAC', size: 400e6, downloadUrl: 'http://dl/b', indexer: 'X' },
      { guid: 'c', title: 'Tony Ballard - Folge 51 Anderes', size: 90e6, downloadUrl: 'http://dl/c', indexer: 'X' },
    ]);
    added.push(Object.fromEntries(url.searchParams));
    return Response.json({ status: true, nzo_ids: ['x'] });
  };
  const rels = await episodeReleases({ name: 'Tony Ballard', dir: ['Tony Ballard', 'Tony Ballard'] }, '50');
  assert.deepEqual(rels.map((r) => [r.guid, r.ok]), [['b', false], ['a', true]]);
  assert.ok(rels.every((r) => !('link' in r)), 'the download link stays on the server');
  assert.deepEqual(await grabEpisode('a'), { ok: true, n: '50' });
  const add = added.find((x) => x.mode === 'addurl');
  assert.equal(add.name, 'http://dl/a');
  assert.equal(add.nzbname, 'Tony Ballard - Folge 50 Der Hexer');
  assert.equal(add.cat, 'audiobooks');
  assert.equal(await grabEpisode('unbekannt'), null);
});

test('SABnzbd state of the episodes: loading with percent, importing, failed; owned and old ones out', async () => {
  const { sabEpisodes } = await import('../src/radioplay.mjs');
  const now = Date.now() / 1000;
  globalThis.fetch = async (u) => {
    const mode = new URL(u).searchParams.get('mode');
    if (mode === 'queue') return Response.json({ queue: { slots: [{ filename: 'Tony Ballard - Folge 50 Der Hexer', percentage: '42', timeleft: '0:03:10' }] } });
    return Response.json({ history: { slots: [
      { name: 'Tony Ballard - Folge 51 A', status: 'Extracting' },
      { name: 'Tony Ballard - Folge 52 B', status: 'Failed' },
      { name: 'Tony Ballard - Folge 53 C', status: 'Completed', completed: now - 60 },
      { name: 'Tony Ballard - Folge 54 D', status: 'Completed', completed: now - 7200 },
      { name: 'Tony Ballard - Folge 49 E', status: 'Completed', completed: now - 60 },
    ] } });
  };
  const got = await sabEpisodes('Tony Ballard', new Set(['49']));
  assert.deepEqual(got.sort((a, b) => a.n - b.n), [
    { n: '50', title: 'Der Hexer', state: 'loading', progress: 42, timeleft: '0:03:10' },
    { n: '51', title: 'A', state: 'processing' }, { n: '52', title: 'B', state: 'failed' }, { n: '53', title: 'C', state: 'processing' },
  ]);
});
