// "Search again" on a stalled download tries another release instead of the one that stalled (#147)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-stalled-'));
process.env.LIBRARY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-lib-'));
const { state, loadState } = await import('../src/store.mjs');
await loadState();
const { approveRequest } = await import('../src/requests.mjs');

const item = (title, guid, size) => `<item><title>${title}</title><guid>${guid}</guid><link>http://ix.test/get/${guid}</link><enclosure url="http://ix.test/get/${guid}" length="${size}" type="application/x-nzb"/><newznab:attr name="size" value="${size}"/><newznab:attr name="category" value="3030"/></item>`;
let items = [];
let sab = [];
globalThis.fetch = async (u) => {
  const url = new URL(String(u));
  if (url.hostname === 'ix.test') return new Response(`<?xml version="1.0"?><rss xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel>${items.join('')}</channel></rss>`);
  if (url.hostname === 'sab.test') {
    const mode = url.searchParams.get('mode'); const name = url.searchParams.get('name');
    sab.push(`${mode} ${name}`);
    if (mode === 'addurl') return Response.json({ status: true, nzo_ids: ['SABnzbd_nzo_NEW'] });
    return Response.json({ status: true });
  }
  throw new Error('network blocked: ' + u);
};
state.settings.indexers = [{ id: 'i', name: 'Ix', url: 'http://ix.test', apiKey: 'k', categories: '3030', enabled: true }];
Object.assign(state.settings.sab, { enabled: true, url: 'http://sab.test', apiKey: 'k', category: 'spokarr' });
state.settings.abs.url = '';
const admin = { id: 'adm', username: 'admin', role: 'admin', permissions: {} };
state.users.push(admin);

const SAME = 'Andy.Weir.Project.Hail.Mary.Read.By.Ray.Porter.Unabridged.M4B';
const OTHER = 'Project.Hail.Mary.Andy.Weir.Read.By.Ray.Porter.Unabridged.MP3';
function stalled(id) {
  const book = { asin: `B00000000${id}`, title: 'Project Hail Mary', subtitle: '', authors: ['Andy Weir'], narrators: ['Ray Porter'], minutes: 970, abridged: false, release: '2021-05-04', series: [], language: 'english', genres: [] };
  const r = {
    id: `r${id}`, asin: book.asin, book, requestedBy: 'adm', createdAt: '2026-11-01T00:00:00Z',
    status: 'downloading', progress: 93, stalled: true, message: { code: 'stalled', params: { hours: 6 } },
    download: { client: 'sab', ref: 'SABnzbd_nzo_OLD' },
    release: { title: SAME, size: 950e6, guid: 'g-same', indexer: 'Ix', protocol: 'usenet' },
  };
  state.requests.push(r);
  return r;
}

test('search again on a stalled download sends another release, not the one that stalled', async () => {
  items = [item(SAME, 'g-same', 950e6), item(OTHER, 'g-other', 700e6)];
  sab = [];
  const r = stalled(1);
  await approveRequest(admin, r.id);
  assert.equal(r.release.guid, 'g-other');
  assert.equal(r.status, 'downloading');
  assert.ok(sab.includes('addurl http://ix.test/get/g-other'), sab.join(' | '));
  assert.ok(!sab.includes('addurl http://ix.test/get/g-same'), sab.join(' | '));
});

test('with no other safe release the stalled download is kept', async () => {
  items = [item(SAME, 'g-same', 950e6)];
  sab = [];
  const r = stalled(2);
  await approveRequest(admin, r.id);
  assert.equal(r.release.guid, 'g-same');
  assert.equal(r.download.ref, 'SABnzbd_nzo_OLD');
  assert.equal(r.progress, 93);
  assert.equal(r.message.code, 'no_other_release');
  assert.deepEqual(sab.filter((c) => !c.startsWith('queue ') && !c.startsWith('history ')), []);
  assert.ok(!sab.some((c) => c.includes('delete')), sab.join(' | '));
});

test('Retry after a failed download skips every release that failed, and starts over when all have', async () => {
  items = [item(SAME, 'g-same', 950e6), item(OTHER, 'g-other', 700e6)];
  const r = stalled(3);
  const fail = () => Object.assign(r, { status: 'failed', stalled: false, message: { code: 'download_failed', params: { error: 'Repair failed' } } });
  fail();
  await approveRequest(admin, r.id);
  assert.equal(r.release.guid, 'g-other');
  items.push(item(OTHER, 'g-third', 600e6));
  fail();
  await approveRequest(admin, r.id);
  assert.equal(r.release.guid, 'g-third');
  fail();
  await approveRequest(admin, r.id);
  assert.equal(r.status, 'downloading');
  assert.ok(['g-same', 'g-other'].includes(r.release.guid), r.release.guid);
});
