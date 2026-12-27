// Fork: a book counts as owned by series, part and author also when Audible calls the series differently
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-part-'));
const { state, loadState } = await import('../src/store.mjs');
await loadState();
Object.assign(state.settings.abs, { url: 'http://abs.test', apiKey: 'k', libraryId: 'lib1' });
const item = (id, title, author, seriesName) => ({ id, path: `/books/${author}/${title}`, media: { numAudioFiles: 1, metadata: { title, authorName: author, asin: '', seriesName } } });
globalThis.fetch = async () => Response.json({ results: [
  item('dcc2', 'Carls Doomsday Scenario', 'Matt Dinniman', 'Dungeon Crawler Carl #2'),
  item('th2', 'Verborgener Feind', 'Timothy Zahn', 'Thrawn - Der Aufstieg #2'),
  item('pe7', 'Teil 7', 'Andreas Masuth', 'Planet Eden #7'),
] });
const { statusResolver } = await import('../src/requests.mjs');

test('"(German Edition)" and a linked Audible series name still find the part', async () => {
  state.settings.general.seriesLinks = { 'thrawn der aufstieg': 'Thrawn Ascendancy' };
  const status = await statusResolver();
  assert.equal(status({ asin: 'B0X', title: 'Dungeon Crawler Carl 02 - Carl’s Doomsday Scenario', authors: ['Matt Dinniman'], series: [{ title: 'Dungeon Crawler Carl (German Edition)', seq: '2' }] })?.absId, 'dcc2');
  assert.equal(status({ asin: 'B0Y', title: 'Star Wars Thrawn - Der Aufstieg - Verborgener Feind', authors: ['Timothy Zahn'], series: [{ title: 'Thrawn Ascendancy', seq: '2' }] })?.absId, 'th2');
  assert.equal(status({ asin: 'B0Z', title: 'Anderes', authors: ['Matt Dinniman'], series: [{ title: 'Dungeon Crawler Carl (German Edition)', seq: '3' }] }), null, 'part 3 is not there');
});

test('a radio play part is owned whoever Audible names as author, a book series still needs the author', async () => {
  const part = (seq, author = 'Markus Topf') => ({ asin: `B0PE${seq}`, title: `Planet Eden ${seq}`, authors: [author], series: [{ title: 'Planet Eden', seq }] });
  assert.equal((await statusResolver())(part('7')), null, 'not marked as a radio play');
  state.settings.general.seriesKinds = { 'planet eden': { kind: 'radio', name: 'Planet Eden' } };
  const status = await statusResolver();
  assert.equal(status(part('7'))?.absId, 'pe7');
  assert.equal(status(part('8')), null, 'part 8 is not there');
  assert.equal(status(part('')), null, 'no part number');
  assert.equal(status({ asin: 'B0W', title: 'x', authors: ['Someone'], series: [{ title: 'Dungeon Crawler Carl', seq: '2' }] }), null);
});
