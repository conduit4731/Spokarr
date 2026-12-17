// The Requests page polls once every 5 seconds, however often the filters are clicked
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// public/pages/requests.js runs in the browser: load it next to small stand-ins for its imports
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'spokarr-fe-'));
after(() => fs.rmSync(sb, { recursive: true, force: true }));
fs.mkdirSync(path.join(sb, 'pages'));
fs.copyFileSync(path.join(root, 'public/pages/requests.js'), path.join(sb, 'pages/requests.js'));
fs.writeFileSync(path.join(sb, 'package.json'), '{"type":"module"}');
fs.writeFileSync(path.join(sb, 'i18n.js'), 'export const t = (k) => k;');
fs.writeFileSync(path.join(sb, 'session.js'), "export const session = { user: { id: 'u1', role: 'admin' } }; export const can = () => true;");
fs.writeFileSync(path.join(sb, 'pages/manual.js'), 'export const openManualRequest = () => {};');
fs.writeFileSync(path.join(sb, 'lib.js'), `
export const calls = { api: 0 };
export const chips = [];
const el = {
  set innerHTML(v) { chips.length = 0; },
  querySelector: () => null,
  querySelectorAll: (sel) => sel !== '[data-filter]' ? [] : ['all', 'pending', 'active'].map((f) => {
    const b = { dataset: { filter: f }, addEventListener: (_, fn) => { b.click = fn; } };
    chips.push(b);
    return b;
  }),
};
export const view = () => el;
export const api = async (p) => {
  if (p !== '/api/requests') return []; // the radio play downloads (fork) are not counted
  calls.api++;
  return [{ id: 'r1', status: 'downloading', createdAt: '2026-01-01', book: { title: 'X', authors: ['A'], narrators: [] }, requestedBy: { id: 'u1' } }];
};
export const avatar = () => '', badge = () => '', busy = () => '', confirmDialog = async () => true, coverOf = () => '';
export const del = async () => {}, empty = () => '', errText = () => '', esc = (s) => String(s ?? ''), msgText = () => '';
export const post = async () => ({}), since = () => '', size = () => '', toast = () => {}, when = () => '';
export const icon = new Proxy({}, { get: () => '' });
`);
globalThis.location = { hash: '#/requests' };
const lib = await import(path.join(sb, 'lib.js'));
const { pageRequests, stopRequests } = await import(path.join(sb, 'pages/requests.js'));
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

test('clicking the filters does not add polling chains', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await pageRequests();
    for (let i = 0; i < 9; i++) { lib.chips[i % 3].click(); await settle(); }
    lib.calls.api = 0;
    for (let i = 0; i < 10; i++) { mock.timers.tick(5000); await settle(); }
    assert.equal(lib.calls.api, 10, 'one request per 5 seconds');
    stopRequests();
    lib.calls.api = 0;
    for (let i = 0; i < 4; i++) { mock.timers.tick(5000); await settle(); }
    assert.equal(lib.calls.api, 0, 'leaving the page stops polling');
  } finally {
    mock.timers.reset();
  }
});
