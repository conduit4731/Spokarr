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
] });
const { statusResolver } = await import('../src/requests.mjs');

test('"(German Edition)" and a linked Audible series name still find the part', async () => {
  state.settings.general.seriesLinks = { 'thrawn der aufstieg': 'Thrawn Ascendancy' };
  const status = await statusResolver();
  assert.equal(status({ asin: 'B0X', title: 'Dungeon Crawler Carl 02 - Carl’s Doomsday Scenario', authors: ['Matt Dinniman'], series: [{ title: 'Dungeon Crawler Carl (German Edition)', seq: '2' }] })?.absId, 'dcc2');
  assert.equal(status({ asin: 'B0Y', title: 'Star Wars Thrawn - Der Aufstieg - Verborgener Feind', authors: ['Timothy Zahn'], series: [{ title: 'Thrawn Ascendancy', seq: '2' }] })?.absId, 'th2');
  assert.equal(status({ asin: 'B0Z', title: 'Anderes', authors: ['Matt Dinniman'], series: [{ title: 'Dungeon Crawler Carl (German Edition)', seq: '3' }] }), null, 'part 3 is not there');
});
