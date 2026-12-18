// Fork: a library book into a series (Author/Series/NN - Title) or out of it, any time
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spokarr-place-'));
process.env.DATA_DIR = path.join(dir, 'data');
process.env.LIBRARY_DIR = path.join(dir, 'lib');
const { loadState, state } = await import('../src/store.mjs');
await loadState();
const { placeItem } = await import('../src/library.mjs');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const lib = path.join(dir, 'lib');
const mk = (p) => fs.mkdirSync(path.join(lib, p), { recursive: true });

test('standalone into the series folder as NN - Title, and back out; ABS gets the series', async () => {
  mk('Timothy Zahn/Thrawn - Der Aufstieg/03 - Teurer Sieg');
  mk('Timothy Zahn/Drohendes Unheil');
  Object.assign(state.settings.abs, { url: 'http://abs.test', apiKey: 'k', libraryId: 'lib1', libraryMount: '/abs' });
  const items = [
    { id: 'a', path: '/abs/Timothy Zahn/Thrawn - Der Aufstieg/03 - Teurer Sieg', media: { numAudioFiles: 1, metadata: { title: 'Teurer Sieg', authorName: 'Timothy Zahn', seriesName: 'Thrawn - Der Aufstieg #3' } } },
    { id: 'b', path: '/abs/Timothy Zahn/Drohendes Unheil', media: { numAudioFiles: 1, metadata: { title: 'Drohendes Unheil', authorName: 'Timothy Zahn', seriesName: '' } } },
  ];
  const patches = [];
  globalThis.fetch = async (u, o = {}) => {
    if (o.method === 'PATCH') { patches.push([String(u), JSON.parse(o.body)]); return Response.json({ updated: true }); }
    if (o.method === 'POST') return new Response('ok');
    return Response.json({ results: items });
  };
  state.requests.push({ id: 'r1', absId: 'b', status: 'available', path: path.join(lib, 'Timothy Zahn/Drohendes Unheil') });

  const r = await placeItem('b', 'Thrawn - Der Aufstieg', '1');
  assert.equal(r.folder, 'Timothy Zahn/Thrawn - Der Aufstieg/01 - Drohendes Unheil');
  assert.ok(fs.existsSync(path.join(lib, r.folder)));
  assert.ok(!fs.existsSync(path.join(lib, 'Timothy Zahn/Drohendes Unheil')));
  assert.deepEqual(patches.at(-1)[1], { metadata: { series: [{ name: 'Thrawn - Der Aufstieg', sequence: '1' }] } });
  assert.equal(state.requests[0].path, path.join(lib, r.folder), 'the request follows the folder');

  items[1].path = '/abs/' + r.folder;
  const back = await placeItem('b', '', '');
  assert.equal(back.folder, 'Timothy Zahn/Drohendes Unheil');
  assert.deepEqual(patches.at(-1)[1], { metadata: { series: [] } });
  assert.ok(fs.existsSync(path.join(lib, 'Timothy Zahn/Thrawn - Der Aufstieg/03 - Teurer Sieg')), 'the series folder with its other part stays');

  await assert.rejects(placeItem('b', 'Thrawn - Der Aufstieg', 'x'), /invalid_part/);
  // a book right in the library folder, without an author folder
  mk('Andy Weir - Der Astronaut');
  (await import('../src/util.mjs')).uncache('abs:items'); // the list was read before this book was added
  items.push({ id: 'c', path: '/abs/Andy Weir - Der Astronaut', media: { numAudioFiles: 1, metadata: { title: 'Der Astronaut', authorName: 'Andy Weir', seriesName: '' } } });
  assert.equal((await placeItem('c', '', '')).folder, 'Andy Weir/Der Astronaut');
  assert.ok(fs.existsSync(path.join(lib, 'Andy Weir/Der Astronaut')) && !fs.existsSync(path.join(lib, 'Andy Weir - Der Astronaut')));
  mk('Timothy Zahn/Thrawn - Der Aufstieg/03 - Drohendes Unheil');
  items[1].path = '/abs/Timothy Zahn/Drohendes Unheil';
  await assert.rejects(placeItem('b', 'Thrawn - Der Aufstieg', '3'), /target_exists/);
});

test('a library series linked to an Audible series by hand: follows look again under that name', async () => {
  const { linkSeries } = await import('../src/watch.mjs');
  state.follows.push({ id: 'f9', userId: 'o', kind: 'series', name: 'Thrawn - Der Aufstieg', libraryKey: 'thrawn der aufstieg', seen: ['X'], found: [], after: 3 });
  await linkSeries('thrawn der aufstieg', 'Thrawn Ascendancy');
  assert.equal(state.settings.general.seriesLinks['thrawn der aufstieg'], 'Thrawn Ascendancy');
  const f = state.follows.find((x) => x.id === 'f9');
  assert.deepEqual([f.name, f.seen, f.after], ['Thrawn Ascendancy', [], 0]);
  await linkSeries('thrawn der aufstieg', '');
  assert.equal(state.settings.general.seriesLinks['thrawn der aufstieg'], undefined);
});
