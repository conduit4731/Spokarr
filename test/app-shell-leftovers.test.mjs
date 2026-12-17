// App shell leftovers: a dialog over the login, the More button by keyboard, pages the user has left
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// public/app.js and public/pages/lists.js run in the browser: load each next to small stand-ins for its imports
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = (files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spokarr-fe-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'pages'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
};
const tick = () => new Promise((r) => setImmediate(r));

// ---------- a minimal DOM: only what app.js and lists.js touch ----------
function el(props = {}) {
  const on = {};
  return {
    ...props, innerHTML: '', hidden: false, classList: { toggle() {} }, dataset: {},
    addEventListener(type, fn) { (on[type] ||= []).push(fn); },
    removeEventListener(type, fn) { on[type] = (on[type] || []).filter((f) => f !== fn); },
    fire(type, ev = {}) { const e = { target: this, currentTarget: this, preventDefault() { e.prevented = true; }, ...ev }; for (const fn of [...(on[type] || [])]) fn(e); return e; },
    querySelector() { return el(); },
    querySelectorAll() { return []; },
    remove() { const i = body.indexOf(this); if (i >= 0) body.splice(i, 1); },
    get isConnected() { return body.includes(this); },
    focus() { doc.activeElement = this; },
  };
}
const body = [];
const byClass = (sel) => body.filter((b) => sel.split(',').some((s) => s.trim() === '.' + b.className));
const ids = {};
const doc = el();
globalThis.document = Object.assign(doc, {
  getElementById: (id) => (ids[id] ||= el({ id })),
  querySelectorAll: (sel) => (/^\.(modal|sheet)-back/.test(sel) ? byClass(sel) : []),
  createElement: () => el(),
  body: { append: (x) => body.push(x) },
});
const win = el();
globalThis.window = Object.assign(win, { scrollTo() {} });
globalThis.location = { hash: '#/' };
globalThis.fakeView = { innerHTML: '', classList: { add() {}, remove() {} }, querySelector: () => null, querySelectorAll: () => [] };

// ---------- app.js with its pages replaced by controllable stand-ins ----------
const shell = sandbox({
  'i18n.js': 'export const lang = "en", setLang = () => {}, t = (k) => k;',
  'session.js': 'export const session = { user: null, config: {}, status: {} }; export const isAdmin = () => false, can = () => false;',
  'lib.js': `
export const api = (url) => globalThis.fakeApi(url);
export const avatar = () => '', empty = (i, s) => 'ERROR ' + s, errText = (e) => e.message, esc = (s) => String(s ?? '');
export const langSwitch = () => '', post = async () => ({}), toast = () => {};
export const view = () => globalThis.fakeView;
export const icon = new Proxy({}, { get: () => '' });`,
  'pages/auth.js': 'export const renderInvite = () => {}; export const renderLogin = () => { globalThis.loginShown = (globalThis.loginShown || 0) + 1; };',
  'pages/book.js': 'export const pageBook = async () => {}, stopBook = () => {};',
  'pages/catalog.js': 'export const pageDiscover = async () => {}, pageList = async () => {}, pageRow = async () => {}, pageSearch = async () => {};',
  'pages/lists.js': 'export const pageLists = async () => { globalThis.fakeView.innerHTML = "lists page"; };',
  'pages/library.js': 'export const pageLibrarySeries = async () => {}, libraryTab = async () => {}, booksTab = async () => {};', // fork
  'pages/requests.js': 'export const pageRequests = () => globalThis.requestsPage(); export const stopRequests = () => {};',
  'pages/settings.js': 'export const pageSettings = async () => {};',
  'pages/users.js': 'export const pageUsers = async () => {};',
});
fs.copyFileSync(path.join(root, 'public/app.js'), path.join(shell, 'app.js'));
let signedIn = true;
globalThis.fakeApi = async (url) => (url === '/api/status' ? { user: signedIn ? { username: 'ann', role: 'user' } : null } : {});
await import(path.join(shell, 'app.js'));
await tick();
const navigate = async (hash) => { location.hash = hash; win.fire('hashchange'); await tick(); };

test('Enter and Space on the More button open the sheet, Escape closes it', () => {
  const more = ids.moreBtn;
  more.focus();
  more.fire('keydown', { key: 'Enter' });
  assert.equal(byClass('.sheet-back').length, 1, 'Enter opens the sheet');
  assert.notEqual(doc.activeElement, more, 'focus moves into the sheet');
  doc.fire('keydown', { key: 'Escape' });
  assert.equal(byClass('.sheet-back').length, 0, 'Escape closes it');
  assert.equal(doc.activeElement, more, 'focus is back on the More button');
  const space = more.fire('keydown', { key: ' ' });
  assert.equal(byClass('.sheet-back').length, 1, 'Space opens the sheet');
  assert.ok(space.prevented, 'Space does not scroll the page');
  doc.fire('keydown', { key: 'Escape' });
  more.fire('keydown', { key: 'a' });
  assert.equal(byClass('.sheet-back').length, 0, 'other keys do nothing');
});

test('pressing More again closes the sheet instead of stacking a second one', () => {
  const more = ids.moreBtn;
  more.fire('keydown', { key: 'Enter' });
  more.fire('keydown', { key: ' ' });
  assert.ok(byClass('.sheet-back').length <= 1, 'at most one sheet');
  assert.equal(byClass('.sheet-back').length, 0, 'the second press closed it');
  more.fire('click');
  more.fire('click');
  more.fire('click');
  assert.equal(byClass('.sheet-back').length, 1, 'a click toggles it as well');
  byClass('.sheet-back')[0].remove(); // gone another way (language switch): the next press opens a new one
  more.fire('click');
  assert.equal(byClass('.sheet-back').length, 1);
  doc.fire('keydown', { key: 'Escape' });
  assert.equal(byClass('.sheet-back').length, 0);
});

// On a phone the bottom nav stays tappable above the open sheet (style.css); that layout needs a real
// browser (hunt41 proofs s07-more-toggle.cjs). What can be checked here: a tap on a nav link closes the sheet.
test('going to another page closes the More sheet', async () => {
  globalThis.requestsPage = async () => {};
  await navigate('#/');
  ids.moreBtn.fire('click');
  assert.equal(byClass('.sheet-back').length, 1);
  await navigate('#/requests');
  assert.equal(byClass('.sheet-back').length, 0, 'the sheet does not stay over the new page');
  ids.moreBtn.fire('click');
  assert.equal(byClass('.sheet-back').length, 1, 'the next tap on More opens it again');
  doc.fire('keydown', { key: 'Escape' });
});

test('the search box timer does not pull the user back after they went to another page', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await navigate('#/');
  ids.searchInput.value = 'dune';
  ids.searchInput.fire('input');
  globalThis.requestsPage = async () => {};
  await navigate('#/requests');
  t.mock.timers.tick(700);
  assert.equal(location.hash, '#/requests');
});

test('the error of a page the user has left does not replace the page they are on now', async () => {
  let fail;
  globalThis.requestsPage = () => new Promise((resolve, reject) => { fail = reject; });
  await navigate('#/requests');
  await navigate('#/lists');
  assert.equal(fakeView.innerHTML, 'lists page');
  fail(new Error('requests failed'));
  await tick();
  assert.equal(fakeView.innerHTML, 'lists page');
});

test('an open dialog and the More sheet go away when the session ends', async () => {
  body.push(Object.assign(el(), { className: 'modal-back' }));
  ids.moreBtn.fire('click');
  assert.equal(byClass('.modal-back, .sheet-back').length, 2);
  signedIn = false;
  const before = globalThis.loginShown || 0;
  win.fire('spokarr:signedout');
  await tick();
  assert.equal(globalThis.loginShown, before + 1, 'the login is shown');
  assert.equal(byClass('.modal-back, .sheet-back').length, 0, 'nothing covers it');
});

// ---------- lists.js: reload after "Sync now" and a Goodreads import ----------
const listsDir = sandbox({
  'i18n.js': 'export const t = (k) => k;',
  'session.js': 'export const can = () => true, isAdmin = () => false;',
  'lib.js': `
export const api = (url) => globalThis.listsApi(url);
export const busy = (btn, fn) => fn(), card = () => '', date = () => '', del = async () => {}, since = () => '';
export const empty = (i, s) => s, errText = (e) => e.message, esc = (s) => String(s ?? ''), toast = () => {};
export const post = async () => ({ added: 1 });
export const view = () => globalThis.listsView;
export const icon = new Proxy({}, { get: () => '' });`,
});
fs.copyFileSync(path.join(root, 'public/pages/lists.js'), path.join(listsDir, 'pages/lists.js'));
fs.writeFileSync(path.join(listsDir, 'pages/library.js'), 'export const libraryTab = async () => {}, booksTab = async () => {};'); // fork
const lists = await import(path.join(listsDir, 'pages/lists.js'));
let loads = 0;
globalThis.listsApi = async (url) => {
  if (url === '/api/me/follows') { loads++; return []; }
  return { settings: { hardcover: { connected: true, count: 1 }, goodreads: {} }, matched: [], open: [] };
};
// every render draws new buttons: the listeners of an earlier render are gone with it
let controls = {};
globalThis.listsView = { set innerHTML(_) { controls = {}; }, querySelectorAll: () => [], querySelector: (sel) => (controls[sel] ||= el()) };
const csv = 'Book Id,Title,Author,ISBN13,Exclusive Shelf\n1,The Long Road,Jane Doe,,to-read\n';

for (const [name, act, ms] of [
  ['Hardcover "Sync now"', () => controls['[data-hc-sync]'].fire('click'), 2500],
  ['a Goodreads import', () => controls['[data-gr-file]'].fire('change', { target: { files: [{ text: async () => csv }] } }), 3000],
]) {
  test(`after ${name} My lists reloads only while the user is still on it`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    location.hash = '#/lists?tab=reading'; // fork: the reading lists are a tab of their own now
    await lists.pageLists('reading');
    act();
    await tick();
    let n = loads;
    t.mock.timers.tick(ms);
    await tick();
    assert.equal(loads, n + 1, 'it reloads while the user stays');

    act();
    await tick();
    location.hash = '#/requests';
    n = loads;
    t.mock.timers.tick(ms);
    await tick();
    assert.equal(loads, n, 'it does not draw over the page the user went to');
  });
}
