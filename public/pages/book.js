// Book detail page
import { t } from '../i18n.js';
import {
  api, avatar, badge, busy, coverOf, date, releaseRows, duration, errText, esc, icon, languageName, msgText, post, since, size, spinner, toast, view, when, year,
} from '../lib.js';
import { can, session } from '../session.js';

let timer = null;
export const stopBook = () => clearTimeout(timer);
const isActive = (b) => ['downloading', 'processing'].includes(b.status?.state);
// Author, narrator and series lead to their own list page
const listLink = (kind, name) => `#/list?kind=${kind}&name=${encodeURIComponent(name)}`;
const nameLinks = (kind, names) => (names || []).map((n) => `<a href="${listLink(kind, n)}">${esc(n)}</a>`).join(', ');
// Genre ladders: every step leads to the genre search of that branch
const genreLinks = (paths) => (paths || []).slice(0, 4).map((p) => {
  const parts = p.split(' > ');
  return parts.map((name, i) => `<a href="#/search?genre=${encodeURIComponent(parts.slice(0, i + 1).join(' > '))}">${esc(name)}</a>`).join(' › ');
}).join('<br>');
const seriesLinks = (series) => (series || []).map((s) => `<a href="${listLink('series', s.title)}">${esc(s.title)}</a>`
  + (s.seq ? ' · ' + esc(t('book.seriesBook', { n: s.seq })) : '')).join(', ');

export async function pageBook(asin) {
  view().innerHTML = `<div class="detail"><div class="detail-inner"><div class="detail-cover skel"></div><div class="detail-info"><div class="skel" style="height:40px;width:70%"></div><div class="skel" style="height:20px;width:40%;margin-top:14px"></div></div></div></div>`;
  const here = location.hash;
  const b = await api('/api/book/' + asin);
  if (location.hash !== here) return; // the user moved on while it loaded (#116)
  render(b);
  if (isActive(b)) timer = setTimeout(() => refresh(asin), 5000);
}
async function refresh(asin) {
  try {
    const b = await api('/api/book/' + asin);
    if (location.hash !== '#/book/' + asin) return;
    const y = window.scrollY;
    const rel = document.getElementById('relSection');
    // a release search still running keeps its section open too, or the redraw hid it for good (#272)
    const reopen = !!rel && !rel.hidden && relAsin === asin && (relData || relLoading === relKey(asin));
    render(b);
    if (reopen) {
      document.getElementById('relSection').hidden = false;
      if (relData) renderReleases(document.getElementById('relBox'), relData, b);
      else showSearching(b);
    }
    window.scrollTo(0, y);
    if (isActive(b)) timer = setTimeout(() => refresh(asin), 5000);
  } catch (e) {
    // keep the page, and look again: a failed look (Spokarr restarting, a network blip) stopped the
    // progress updates for good, although the server was back a moment later. Signed out (401): the
    // login page takes over, nothing to look at.
    if (e?.status !== 401 && location.hash === '#/book/' + asin) timer = setTimeout(() => refresh(asin), 5000);
  }
}

function actionButtons(b) {
  const st = b.status?.state;
  const req = b.request;
  const out = [];
  if (st === 'available') {
    const url = session.config.absUrl;
    out.push(url
      ? `<a class="btn btn-green" href="${esc(url)}${b.status.absId ? '/item/' + b.status.absId : ''}" target="_blank" rel="noopener">${icon.play}${esc(t('book.listen'))}</a>`
      : `<button class="btn btn-green" disabled>${icon.check}${esc(t('status.available'))}</button>`);
  } else if (st === 'downloading' && req?.stalled && can('manageRequests') && req.id) {
    out.push(`<button class="btn btn-primary" data-approve="${req.id}">${icon.refresh}${esc(t('req.retry'))}</button>`);
  } else if (st === 'downloading' || st === 'processing') {
    out.push(`<button class="btn btn-primary" disabled>${icon.down}${esc(t(st === 'downloading' ? 'book.downloadingBtn' : 'book.importingBtn'))}</button>`);
  } else if (st === 'pending') {
    if (can('manageRequests') && req?.id) {
      out.push(`<button class="btn btn-green" data-approve="${req.id}">${icon.check}${esc(t('book.approve'))}</button>`);
      out.push(`<button class="btn btn-ghost" data-decline="${req.id}">${icon.x}${esc(t('book.decline'))}</button>`);
    } else {
      out.push(`<button class="btn btn-primary" disabled>${icon.clock}${esc(t('book.pendingBtn'))}</button>`);
    }
  } else if (st === 'not_found' && req?.decidedBy && req.message?.code === 'not_released') {
    // an approved pre-order waits for its release date: asking again is refused (409, #133), so the
    // button would only ever answer "already requested"
    out.push(`<button class="btn btn-primary" disabled>${icon.clock}${esc(t('book.preorderBtn'))}</button>`);
  } else if (can('request')) {
    out.push(`<button class="btn btn-primary" id="reqBtn">${icon.plus}${esc(t(st ? 'book.requestAgain' : 'book.request'))}</button>`);
  }
  if (can('manageRequests')) out.push(`<button class="btn btn-ghost" id="relBtn">${icon.list}${esc(t('book.releases'))}</button>`);
  // fork: a book in another language - remember it, its translation joins the reading list once out
  const lang = session.config?.contentLanguage;
  if (st !== 'available' && b.language && lang && b.language.toLowerCase() !== lang.toLowerCase()) {
    out.push(`<button class="btn btn-ghost" data-wait>${icon.plus}${esc(t('wait.mark'))}</button>`);
  }
  return out.join('');
}

function render(b) {
  const st = b.status;
  const req = b.request;
  const series = b.series?.[0];
  const edition = b.abridged ? t('book.abridged') : t('book.unabridged');
  const progress = st?.state === 'downloading'
    ? `<div class="progress"><i style="width:${Math.max(2, st.progress || 0)}%"></i></div><div class="facts" style="margin-top:8px"><span>${Math.round(st.progress || 0)} %${req?.eta ? ' · ' + esc(t('book.left', { t: req.eta })) : ''}</span></div>`
    : '';
  const message = req?.message && st?.state !== 'available' ? `<div class="facts note">${esc(msgText(req.message))}${req.nextSearch && req.message?.code !== 'not_released' ? ` ${esc(t('req.nextSearch', { t: when(req.nextSearch) }))}` : ''}</div>` : '';
  const chosen = req?.chosen ? `<div class="facts note">${esc(t('manual.chosen'))}: <b>${esc(req.chosen.title)}</b> · ${size(req.chosen.size)} · ${esc(req.chosen.indexer)}</div>` : '';
  const requester = req?.requestedBy && st?.state !== 'available'
    ? `<div class="facts requester">${avatar(req.requestedBy.username, 'sm')}<span>${esc(t('book.requestedBy', { name: req.requestedBy.username }))} · ${esc(since(req.createdAt))}</span></div>` : '';
  const row = (label, value) => `<div>${esc(label)}</div><div>${value || '–'}</div>`;

  view().innerHTML = `
  <div class="detail">
    <div class="detail-bg" style="background-image:url('${esc(coverOf(b, false))}')"></div>
    <div class="detail-inner">
      <img class="detail-cover" src="${esc(coverOf(b, false))}" alt="">
      <div class="detail-info">
        <div class="badges">${badge(st)}${b.manual ? `<span class="badge b-manual">${esc(t('manual.badge'))}</span>` : ''}${b.drama ? `<span class="badge b-type">${esc(t('manual.kindDrama'))}</span>` : ''}<span class="badge b-type">${esc(edition)}</span>${b.language ? `<span class="badge b-type">${esc(languageName(b.language))}</span>` : ''}</div>
        <h1>${esc(b.title)}</h1>
        ${b.subtitle ? `<div class="sub">${esc(b.subtitle)}</div>` : ''}
        <div class="facts">
          <span><b>${esc(t('book.by'))}</b>${nameLinks('author', b.authors)}</span>
          ${b.narrators.length ? `<span><b>${esc(t('book.narratedBy'))}</b>${nameLinks('narrator', b.narrators)}</span>` : ''}
          ${b.minutes ? `<span>${duration(b.minutes)}</span>` : ''}
          ${b.release ? `<span>${year(b.release)}</span>` : ''}
        </div>
        ${requester}${chosen}${message}${progress}
        <div class="actions">${actionButtons(b)}</div>
      </div>
    </div>
  </div>
  <div class="detail-grid">
    <div>
      ${b.summary ? `<div class="section"><h3>${esc(t('book.description'))}</h3><div class="overview">${esc(b.summary)}</div></div>` : ''}
      ${st?.state === 'available' && st.absId && session.user?.role === 'admin' ? `<div class="section" id="placeSection" data-abs="${esc(st.absId)}"><h3>${esc(t('place.title'))}</h3><div class="panel place-box">${spinner}</div></div>` : ''}
      <div class="section" id="relSection" hidden><h3>${esc(t('book.releasesTitle'))}</h3><div class="panel releases" id="relBox"></div></div>
    </div>
    <div class="section">
      <div class="panel kv">
        ${b.series?.length ? row(t('book.series'), seriesLinks(b.series)) : ''}
        ${row(t('book.author'), nameLinks('author', b.authors))}
        ${row(t('book.narrator'), nameLinks('narrator', b.narrators))}
        ${row(t('book.length'), duration(b.minutes))}
        ${row(t('book.edition'), esc(edition))}
        ${row(t('book.released'), b.manual ? year(b.release) : date(b.release))}
        ${b.categories?.length ? row(t('book.genre'), genreLinks(b.categories)) : ''}
        ${row(t('book.publisher'), esc(b.publisher))}
        ${b.rating ? row(t('book.rating'), '★ ' + b.rating.toFixed(1)) : ''}
        ${b.manual ? row(t('manual.source'), esc(t(b.requireNarrator ? 'manual.sourceNarrator' : 'manual.sourceText'))) : row('ASIN', session.status?.audibleWeb ? `<a href="${esc(session.status.audibleWeb)}/pd/${encodeURIComponent(b.asin)}" target="_blank" rel="noopener">${esc(b.asin)}</a>` : esc(b.asin))}
      </div>
    </div>
  </div>`;

  const v = view();
  v.querySelector('#reqBtn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.innerHTML = `${spinner}${esc(t('book.searching'))}`;
    try {
      const r = await post('/api/requests', { asin: b.asin });
      if (r.status === 'downloading') toast(t('toast.requested'), 'ok');
      else if (r.status === 'pending') toast(t('toast.pending'), 'ok');
      else toast(msgText(r.message) || t('toast.noMatch'), 'err');
      refresh(b.asin);
    } catch (err) {
      toast(errText(err), 'err');
      refresh(b.asin);
    }
  });
  v.querySelector('[data-wait]')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    try { await post('/api/me/lists/wait', { asin: b.asin }); toast(t('wait.done'), 'ok'); e.currentTarget.disabled = true; } catch (err) { toast(errText(err), 'err'); }
  }));
  v.querySelector('[data-approve]')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    try {
      const r = await post(`/api/requests/${e.currentTarget.dataset.approve}/approve`);
      const ok = r.status === 'downloading' && !r.stalled;
      toast(ok ? t('toast.approved') : (msgText(r.message) || t('toast.noMatch')), ok ? 'ok' : 'err');
    } catch (err) { toast(errText(err), 'err'); }
    refresh(b.asin);
  }));
  v.querySelector('[data-decline]')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    try { await post(`/api/requests/${e.currentTarget.dataset.decline}/decline`); toast(t('toast.declined')); } catch (err) { toast(errText(err), 'err'); }
    refresh(b.asin);
  }));
  v.querySelector('#relBtn')?.addEventListener('click', () => loadReleases(b));
  const place = v.querySelector('#placeSection');
  if (place) loadPlace(place.querySelector('.place-box'), place.dataset.abs);
}

// fork: where the book sits in the library - part of a series with its number, or a standalone book; changeable any time
async function loadPlace(box, id) {
  let it;
  try { it = await api(`/api/library/item/${encodeURIComponent(id)}`); } catch (e) { box.innerHTML = `<p class="muted">${esc(errText(e))}</p>`; return; }
  const cur = it.series[0];
  box.innerHTML = `<p class="muted">${esc(cur ? t('place.inSeries', { name: cur.name, n: cur.seq ?? '?' }) : t('place.standalone'))} · <code>${esc(it.folder)}</code></p>
    <form class="sortbar" data-place><label class="field"><span>${esc(t('place.series'))}</span><input name="name" list="placeSeries" value="${esc(cur?.name || '')}" autocomplete="off"></label>
      <label class="field"><span>${esc(t('place.part'))}</span><input name="seq" inputmode="decimal" size="5" value="${esc(cur?.seq ?? '')}"></label>
      <button class="btn btn-primary">${esc(t('place.save'))}</button>${cur ? `<button type="button" class="btn btn-ghost" data-standalone>${esc(t('place.makeStandalone'))}</button>` : ''}</form>
    <datalist id="placeSeries">${it.seriesNames.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
    <small class="muted">${esc(t('place.hint'))}</small>`;
  const send = (btn, name, seq) => busy(btn, async () => {
    try {
      const r = await api(`/api/library/item/${encodeURIComponent(id)}/series`, { method: 'PUT', body: JSON.stringify({ name, seq }) });
      toast(t('place.done', { folder: r.folder }), 'ok');
      loadPlace(box, id);
    } catch (e) { toast(errText(e), 'err'); }
  });
  const f = box.querySelector('[data-place]');
  f.addEventListener('submit', (e) => { e.preventDefault(); send(f.querySelector('.btn-primary'), f.name.value.trim(), f.seq.value.trim()); });
  box.querySelector('[data-standalone]')?.addEventListener('click', (e) => send(e.currentTarget, '', ''));
}

let relData = null;
let relAsin = null;
let relOrder = 'score';
// a search term of one's own, for books the release names call differently than Audible ("" = Spokarr's own search)
let relTerm = '';
let relLoading = null; // asin and term of the release search still running
const relKey = (asin) => asin + '\n' + relTerm;
// Score is the default order the server returns; the rest is a plain local re-sort.
const REL_ORDERS = {
  score: null,
  size: (a, b) => (b.size || 0) - (a.size || 0),
  // pubDate comes from the indexer as an RFC 822 string, so compare timestamps instead of text
  new: (a, b) => (Date.parse(b.pubDate) || 0) - (Date.parse(a.pubDate) || 0),
  seeders: (a, b) => (b.seeders || 0) - (a.seeders || 0),
  indexer: (a, b) => String(a.indexer || '').localeCompare(String(b.indexer || ''), 'de'),
};

const relSearch = (b) => `<form class="sortbar rel-search" data-rel-search><label class="field"><span>${esc(t('rel.term'))}</span>`
  + `<input type="search" name="q" value="${esc(relTerm)}" placeholder="${esc(b.title)}" autocomplete="off"></label>`
  + `<button class="btn btn-ghost" type="submit">${esc(t('rel.searchBtn'))}</button></form>`;
function bindSearch(box, b) {
  box.querySelector('[data-rel-search]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    relTerm = e.target.q.value.trim();
    loadReleases(b);
  });
}
function renderReleases(box, rels, b) {
  relData = rels;
  relAsin = b.asin;
  const sorted = REL_ORDERS[relOrder] ? [...rels].sort(REL_ORDERS[relOrder]) : rels;
  box.innerHTML = relSearch(b) + (sorted.length
    ? `<div class="sortbar"><label class="field"><span>${esc(t('discover.sort'))}</span><select data-rel-order>${['score', 'size', 'new', 'seeders', 'indexer'].map((k) => `<option value="${k}" ${k === relOrder ? 'selected' : ''}>${esc(t('rel.order.' + k))}</option>`).join('')}</select></label></div>`
      + releaseRows(sorted, t('rel.download'))
    : `<div class="rel"><div></div><div class="name">${esc(t(relTerm ? 'rel.noneTerm' : 'rel.none'))}</div></div>`);
  box.querySelector('[data-rel-order]')?.addEventListener('change', (e) => { relOrder = e.target.value; renderReleases(box, rels, b); });
  bindSearch(box, b);
  bindReleases(b);
}
// the search form stays usable while a search runs: another term replaces the running search
function showSearching(b) {
  const box = document.getElementById('relBox');
  box.innerHTML = relSearch(b) + `<div class="rel">${spinner}<div class="name">${esc(t('rel.searching'))}</div></div>`;
  bindSearch(box, b);
}
async function loadReleases(b) {
  const sec = document.getElementById('relSection');
  if (relAsin !== b.asin) relTerm = '';
  relAsin = b.asin;
  sec.hidden = false;
  showSearching(b);
  sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const key = relKey(b.asin);
  if (relLoading === key) return; // a second click while the search runs does not start another (#272)
  relLoading = key;
  relData = null;
  let rels, err;
  try { rels = await api(`/api/book/${b.asin}/releases${relTerm ? '?q=' + encodeURIComponent(relTerm) : ''}`); } catch (e) { err = e; }
  if (relLoading !== key) return; // a search for another book or another term took over
  relLoading = null;
  // the page may have been redrawn (progress refresh) or left while it searched: write into the box
  // shown now, and only while this book is still on screen (#272)
  const box = document.getElementById('relBox');
  if (location.hash !== '#/book/' + b.asin || !box) return;
  if (err) {
    box.innerHTML = relSearch(b) + `<div class="rel"><div></div><div class="name">${esc(errText(err))}</div></div>`;
    bindSearch(box, b);
  } else renderReleases(box, rels, b);
}
function bindReleases(b) {
  document.querySelectorAll('#relBox [data-guid]').forEach((btn) => btn.addEventListener('click', () => busy(btn, async () => {
    try {
      await post(`/api/book/${b.asin}/download`, { guid: btn.dataset.guid, q: relTerm });
      toast(t('toast.started'), 'ok');
      refresh(b.asin);
    } catch (e) { toast(errText(e), 'err'); }
  })));
}
