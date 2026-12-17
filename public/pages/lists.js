// My lists: followed authors and series, reading list from Hardcover or a Goodreads export
import { t } from '../i18n.js';
import { api, busy, card, date, del, empty, errText, esc, icon, post, since, toast, view } from '../lib.js';
import { can, isAdmin } from '../session.js';
import { booksTab, libraryTab } from './library.js';

// fork: the page in tabs like Audiobookshelf - its series, radio plays and standalone books. The reading lists
// are under Settings for an admin; other users (no Settings) keep them as a tab here.
const tabsFor = () => (isAdmin() ? ['library', 'radio', 'books'] : ['library', 'radio', 'books', 'reading']);
let outerHead = null; // the head of Settings when the reading lists are shown there
const tabBar = (tab) => `<nav class="tabs">${tabsFor().map((k) => `<a href="#/lists${k === 'library' ? '' : '?tab=' + k}" class="${k === tab ? 'on' : ''}">${esc(t('lists.tab.' + k))}</a>`).join('')}</nav>`;

const put = (path, body) => api(path, { method: 'PUT', body: JSON.stringify(body) });
// reload the page a little later, but only if the user is still on it (#277)
const reloadLater = (ms) => {
  const here = location.hash;
  setTimeout(() => { if (location.hash === here) pageLists('reading', outerHead); }, ms);
};

export async function pageLists(tab = 'library', settingsHead = null) {
  const v = view();
  outerHead = tab === 'reading' ? settingsHead : null;
  if (!tabsFor().includes(tab) && !outerHead) tab = 'library';
  const head = outerHead || `<h1 class="page-title">${esc(t('lists.title'))}</h1>${tabBar(tab)}`;
  v.innerHTML = `${head}<div class="skel skel-card"></div>`;
  if (tab === 'radio') { await libraryTab(v, head, () => '', 'radio'); return; }
  if (tab === 'books') { await booksTab(v, head); return; }
  const [follows, lists] = await Promise.all([api('/api/me/follows'), tab === 'library' ? null : api('/api/me/lists')]);
  if (tab === 'library') {
    // the follows that are no series of the library (authors, narrators, other series) stay listed below it
    await libraryTab(v, head, (keys) => {
      const others = follows.filter((f) => !(f.kind === 'series' && (keys.has(f.libraryKey) || keys.has(f.key))));
      return others.length ? `<section class="panel lists-card"><h2>${esc(t('lists.otherFollows'))}</h2>${followRowsOf(others)}</section>` : '';
    }, 'book');
    bindFollows(v, follows);
    return;
  }
  const s = lists.settings;
  const mayRequest = can('request');
  const hc = s.hardcover;
  v.innerHTML = `
    ${head}
    <section class="panel lists-card">
      <h2>${esc(t('lists.reading'))}</h2>
      <p class="muted">${esc(t('lists.readingHint'))}</p>
      ${mayRequest ? `<label class="toggle"><input type="checkbox" data-list-auto ${s.auto ? 'checked' : ''}><span class="switch"></span><span><b>${esc(t('lists.auto'))}</b><small>${esc(t('lists.autoHint'))}</small></span></label>` : ''}
      <div class="grid-2 lists-sources">
        <div class="source">
          <h3><img src="/icons/hardcover.svg" alt="" width="20" height="20">Hardcover</h3>
          <p class="muted">${esc(t('lists.hardcoverHint'))}</p>
          ${hc.connected
            ? `<p>${icon.check} ${esc(t('lists.hardcoverOn', { n: hc.count }))}${hc.syncedAt ? ' · ' + esc(since(hc.syncedAt)) : ''}</p>
               ${hc.error ? `<div class="form-error">${esc(t('err.' + hc.error) !== 'err.' + hc.error ? t('err.' + hc.error, hc.errorParams || {}) : hc.error)}</div>` : ''}
               <div class="btn-row"><button class="btn btn-sm btn-ghost" data-hc-sync>${icon.refresh}${esc(t('lists.syncNow'))}</button>
               <button class="btn btn-sm btn-ghost" data-hc-off>${icon.x}${esc(t('lists.disconnect'))}</button></div>`
            : `<form class="form" data-hc-form><label class="field"><span>${esc(t('lists.hardcoverToken'))}</span><input name="token" type="password" autocomplete="off" required placeholder="eyJ…"><small>${t('lists.hardcoverTokenHint')}</small></label>
               <button class="btn btn-sm btn-primary" type="submit">${icon.link}${esc(t('lists.connect'))}</button></form>`}
        </div>
        <div class="source">
          <h3><img src="/icons/goodreads.svg" alt="" width="20" height="20">Goodreads</h3>
          <p class="muted">${esc(t('lists.goodreadsHint'))}</p>
          ${s.goodreads.importedAt ? `<p>${icon.check} ${esc(t('lists.goodreadsOn', { n: s.goodreads.count, d: date(s.goodreads.importedAt) }))}</p>` : ''}
          <label class="btn btn-sm btn-ghost file-btn">${icon.import}${esc(t('lists.importCsv'))}<input type="file" accept=".csv,text/csv" data-gr-file hidden></label>
        </div>
        <div class="source">
          <h3>StoryGraph</h3>
          <p class="muted">${esc(t('lists.storygraphHint'))}</p>
          ${s.storygraph?.importedAt ? `<p>${icon.check} ${esc(t('lists.goodreadsOn', { n: s.storygraph.count, d: date(s.storygraph.importedAt) }))}</p>` : ''}
          <label class="btn btn-sm btn-ghost file-btn">${icon.import}${esc(t('lists.importCsv'))}<input type="file" accept=".csv,text/csv" data-sg-file hidden></label>
        </div>
      </div>
    </section>
    ${lists.matched.length ? `<section class="row"><div class="row-head"><h2>${esc(t('lists.matched'))}<span class="row-count">${lists.matched.length}</span></h2></div>
      <div class="grid">${lists.matched.map(card).join('')}</div></section>` : ''}
    ${lists.waiting?.length ? `<section class="row"><div class="row-head"><h2>${esc(t('wait.title'))}<span class="row-count">${lists.waiting.length}</span></h2></div>
      <p class="muted">${esc(t('wait.hint'))}</p>
      <div class="grid">${lists.waiting.map((b) => `<div class="wait-item" data-entry="${esc(b.listId)}">${card(b)}<button class="btn btn-sm btn-ghost" data-remove>${icon.trash}${esc(t('lists.remove'))}</button></div>`).join('')}</div></section>` : ''}
    ${lists.open.length ? `<details class="panel lists-card"><summary>${esc(t('lists.open', { n: lists.open.length }))}</summary>
      <p class="muted">${esc(t('lists.openHint'))}</p>
      <ul class="open-list">${lists.open.map((x) => `<li data-entry="${esc(x.id)}"><span><b>${esc(x.title)}</b> · ${esc(x.author)}</span>
        <a class="btn btn-sm btn-ghost" href="#/search?q=${encodeURIComponent(x.title + ' ' + x.author)}">${icon.search}</a>
        <button class="icon-btn" data-remove title="${esc(t('lists.remove'))}" aria-label="${esc(t('lists.remove'))}">${icon.trash}</button></li>`).join('')}</ul>
    </details>` : ''}
    ${!lists.matched.length && !lists.open.length ? empty(icon.list, t('lists.empty')) : ''}`;

  v.querySelector('[data-list-auto]')?.addEventListener('change', async (e) => {
    try { await put('/api/me/lists', { auto: e.target.checked }); toast(t(e.target.checked ? 'lists.autoOn' : 'follow.autoOff'), 'ok'); } catch (err) { toast(errText(err), 'err'); }
  });
  v.querySelector('[data-hc-form]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    busy(f.querySelector('[type=submit]'), async () => {
      try { await put('/api/me/lists', { hardcoverToken: f.token.value }); toast(t('lists.connected'), 'ok'); pageLists(tab, outerHead); } catch (err) { toast(errText(err), 'err'); }
    });
  });
  v.querySelector('[data-hc-sync]')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    try { await post('/api/me/lists/hardcover/sync'); toast(t('lists.synced'), 'ok'); reloadLater(2500); } catch (err) { toast(errText(err), 'err'); pageLists(tab, outerHead); }
  }));
  v.querySelector('[data-hc-off]')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    try { await put('/api/me/lists', { hardcoverToken: '' }); pageLists(tab, outerHead); } catch (err) { toast(errText(err), 'err'); }
  }));
  const importCsv = (sg) => async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const rows = sg ? storygraphRows(text) : goodreadsRows(text);
      if (!rows.length) { toast(t('lists.csvEmpty'), 'err'); return; }
      const r = await post(sg ? '/api/me/lists/storygraph' : '/api/me/lists/goodreads', { rows });
      toast(t('lists.imported', { n: r.added }), 'ok');
      reloadLater(3000);
    } catch (err) { toast(errText(err), 'err'); }
  };
  v.querySelector('[data-gr-file]')?.addEventListener('change', importCsv(false));
  v.querySelector('[data-sg-file]')?.addEventListener('change', importCsv(true)); // fork: StoryGraph
  v.querySelectorAll('[data-entry]').forEach((li) => li.querySelector('[data-remove]').addEventListener('click', async () => {
    try { await del('/api/me/lists/' + li.dataset.entry); li.remove(); } catch (err) { toast(errText(err), 'err'); }
  }));
}

// fork: followed authors, narrators and series outside the library, shown below the library
const followRowsOf = (follows) => `<div class="follow-list">${follows.map((f) => `
  <div class="follow-item" data-id="${esc(f.id)}">
    <a href="#/list?kind=${encodeURIComponent(f.kind)}&name=${encodeURIComponent(f.name)}"><b>${esc(f.name)}</b><small>${esc(t('lists.kind.' + f.kind))}${f.newCount ? ' · ' + esc(t('lists.newCount', { n: f.newCount })) : ''}</small></a>
    ${can('request') ? `<label class="mini-toggle"><input type="checkbox" data-auto ${f.auto ? 'checked' : ''}><span>${esc(t('follow.auto'))}</span></label>` : ''}
    <button class="icon-btn" data-unfollow title="${esc(t('follow.unfollow'))}" aria-label="${esc(t('follow.unfollow'))}">${icon.trash}</button>
  </div>`).join('')}</div>`;
function bindFollows(v, follows) {
  v.querySelectorAll('.follow-item').forEach((row) => {
    const id = row.dataset.id;
    row.querySelector('[data-unfollow]').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      try { await del('/api/me/follows/' + id); row.remove(); } catch (err) { toast(errText(err), 'err'); }
    }));
    row.querySelector('[data-auto]')?.addEventListener('change', async (e) => {
      const f = follows.find((x) => x.id === id);
      try { await post('/api/me/follows', { kind: f.kind, name: f.name, auto: e.target.checked }); toast(t(e.target.checked ? 'follow.autoOn' : 'follow.autoOff'), 'ok'); } catch (err) { toast(errText(err), 'err'); }
    });
  });
}

/** CSV as Goodreads exports it (quoted fields, commas and line breaks inside quotes) */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

/**
 * Fork: the "to-read" rows of a StoryGraph export (Manage account → Export StoryGraph library):
 * columns Title, Authors, ISBN/UID, Read Status. Several authors are joined by ", ", the first counts.
 */
export function storygraphRows(text) {
  const [head, ...rows] = parseCsv(text.replace(/^\uFEFF/, ''));
  if (!head) return [];
  const col = (name) => head.findIndex((h) => h.trim().toLowerCase() === name);
  const title = col('title'); const author = col('authors'); const isbn = col('isbn/uid'); const status = col('read status');
  if (title < 0 || author < 0) return [];
  return rows
    .filter((r) => status < 0 || ['to-read', 'currently-reading'].includes((r[status] || '').trim().toLowerCase()))
    .map((r) => ({ id: isbn >= 0 && r[isbn]?.trim() ? 'sg:' + r[isbn].trim() : undefined, title: r[title], author: (r[author] || '').split(',')[0].trim(), isbn: (r[isbn] || '').replace(/[^0-9X]/gi, '') }))
    .filter((r) => r.title && r.author);
}

/** The "to-read" rows of a Goodreads library export: id, title, author, ISBN */
export function goodreadsRows(text) {
  const [head, ...rows] = parseCsv(text.replace(/^﻿/, ''));
  if (!head) return [];
  const col = (name) => head.findIndex((h) => h.trim().toLowerCase() === name);
  const id = col('book id'); const title = col('title'); const author = col('author');
  const isbn = col('isbn13') >= 0 ? col('isbn13') : col('isbn'); const shelf = col('exclusive shelf');
  if (title < 0 || author < 0) return [];
  return rows
    .filter((r) => shelf < 0 || (r[shelf] || '').trim() === 'to-read')
    .map((r) => ({ id: id >= 0 && r[id] ? 'gr:' + r[id].trim() : undefined, title: r[title], author: r[author], isbn: (r[isbn] || '').replace(/[="]/g, '') }))
    .filter((r) => r.title && r.author);
}
