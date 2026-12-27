// Fork: Lists → Library, the series of the Audiobookshelf library as Audiobookshelf shows them
import { t } from '../i18n.js';
import { api, badge, busy, card, date, empty, errText, esc, icon, modal, post, releaseRows, spinner, toast, view } from '../lib.js';
import { isAdmin } from '../session.js';

const cover = (id) => `/api/library/cover/${encodeURIComponent(id)}`;
let cache = null; // the list of one visit: the series page reads it again without asking the server

const load = async () => (cache = await api('/api/me/library'));

/** A series as a stack of its first covers, its name and how many books - like Audiobookshelf's shelf.
 * Following happens on the series page. */
export const seriesCard = (s) => `<div class="series-card${s.followName ? ' followed' : ''}" data-key="${esc(s.key)}">
  <a href="#/library-series?key=${encodeURIComponent(s.key)}" title="${esc(s.name)}">
  <div class="series-stack">${s.books.slice(0, 4).map((b, i) => `<img src="${esc(cover(b.id))}" alt="" loading="lazy" style="--i:${i}">`).join('')}
    <span class="series-count">${s.books.length}</span>${s.kind === 'radio' ? `<span class="series-kind">${esc(t('library.kind.radio'))}</span>` : ''}${s.followName && s.newCount ? `<span class="series-new">${esc(t('library.new', { n: s.newCount }))}</span>` : ''}</div>
  <div class="card-meta"><div class="t">${esc(s.name)}</div><div class="a">${esc(s.books[0]?.author || '')}</div></div></a>
</div>`;

const SORTS = {
  name: (a, b) => a.name.localeCompare(b.name, 'de'),
  new: (a, b) => (b.followName ? b.newCount : -1) - (a.followName ? a.newCount : -1) || SORTS.name(a, b),
  followed: (a, b) => !!b.followName - !!a.followName || SORTS.name(a, b),
  books: (a, b) => b.books.length - a.books.length || SORTS.name(a, b),
};
const SHOW = { all: () => true, followed: (s) => !!s.followName, unfollowed: (s) => !s.followName };
const select = (name, keys, current) => `<label class="field"><span>${esc(t('library.' + name))}</span><select data-${name}>${keys.map((k) => `<option value="${k}" ${k === current ? 'selected' : ''}>${esc(t(`library.${name}.${k}`))}</option>`).join('')}</select></label>`;

/** Lists → Library: the series, filter, sort and show on the right */
export async function libraryTab(v, head, extra = () => '', kind = 'book') {
  let list;
  try { list = (await load()).filter((s) => s.kind === kind); } catch (e) { v.innerHTML = head + empty(icon.warn, errText(e)); return; }
  const pref = JSON.parse(localStorage.getItem('libraryView') || '{}');
  const opts = { sort: SORTS[pref.sort] ? pref.sort : 'name', show: SHOW[pref.show] ? pref.show : 'all', q: '' };
  v.innerHTML = head + (list.length
    ? `<div class="library-bar"><p class="muted" data-n></p>
        <div class="library-tools"><label class="field"><span>${esc(t('library.filter'))}</span><input type="search" data-filter placeholder="${esc(t('library.filterHint'))}"></label>
        ${select('sort', Object.keys(SORTS), opts.sort)}${select('show', Object.keys(SHOW), opts.show)}</div></div>
       <div class="series-grid"></div>`
    : empty(icon.list, t('library.empty'))) + extra(new Set(list.map((s) => s.key)));
  const grid = v.querySelector('.series-grid');
  if (!grid) return;
  const draw = () => {
    const q = opts.q.toLowerCase();
    const shown = list.filter(SHOW[opts.show]).filter((s) => !q || s.name.toLowerCase().includes(q) || s.books.some((b) => b.author.toLowerCase().includes(q))).sort(SORTS[opts.sort]);
    grid.innerHTML = shown.map(seriesCard).join('');
    v.querySelector('[data-n]').textContent = t('library.count', { n: shown.length });
  };
  const keep = () => localStorage.setItem('libraryView', JSON.stringify({ sort: opts.sort, show: opts.show }));
  v.querySelector('[data-filter]').addEventListener('input', (e) => { opts.q = e.target.value.trim(); draw(); });
  v.querySelector('[data-sort]').addEventListener('change', (e) => { opts.sort = e.target.value; keep(); draw(); });
  v.querySelector('[data-show]').addEventListener('change', (e) => { opts.show = e.target.value; keep(); draw(); });
  draw();
}

/** Lists → Standalone books: the books of the library outside any series, filter and sort like the series */
export async function booksTab(v, head) {
  let list;
  try { list = await api('/api/me/library/books'); } catch (e) { v.innerHTML = head + empty(icon.warn, errText(e)); return; }
  const opts = { q: '', sort: localStorage.getItem('libraryBooksSort') === 'author' ? 'author' : 'name' };
  const by = { name: (a, b) => a.title.localeCompare(b.title, 'de'), author: (a, b) => a.author.localeCompare(b.author, 'de') || a.title.localeCompare(b.title, 'de') };
  v.innerHTML = head + (list.length
    ? `<div class="library-bar"><p class="muted" data-n></p>
        <div class="library-tools"><label class="field"><span>${esc(t('library.filter'))}</span><input type="search" data-filter placeholder="${esc(t('library.booksFilterHint'))}"></label>
        <label class="field"><span>${esc(t('library.sort'))}</span><select data-sort>${['name', 'author'].map((k) => `<option value="${k}" ${k === opts.sort ? 'selected' : ''}>${esc(t('library.booksSort.' + k))}</option>`).join('')}</select></label></div></div>
       <div class="grid" data-books></div>`
    : empty(icon.book, t('library.booksEmpty')));
  const grid = v.querySelector('[data-books]');
  if (!grid) return;
  const draw = () => {
    const q = opts.q.toLowerCase();
    const shown = list.filter((b) => !q || b.title.toLowerCase().includes(q) || b.author.toLowerCase().includes(q)).sort(by[opts.sort]);
    grid.innerHTML = shown.map((b) => `<a class="card" href="${/^[A-Z0-9]{10}$/.test(b.asin) ? '#/book/' + b.asin : '#/search?q=' + encodeURIComponent(b.title)}" title="${esc(b.title)}">
      <div class="cover-box"><img class="cover" src="${esc(cover(b.id))}" alt="" loading="lazy"></div>
      <div class="card-meta"><div class="t">${esc(b.title)}</div><div class="a">${esc(b.author)}</div></div></a>`).join('');
    v.querySelector('[data-n]').textContent = t('library.booksCount', { n: shown.length });
  };
  v.querySelector('[data-filter]').addEventListener('input', (e) => { opts.q = e.target.value.trim(); draw(); });
  v.querySelector('[data-sort]').addEventListener('change', (e) => { opts.sort = e.target.value; localStorage.setItem('libraryBooksSort', opts.sort); draw(); });
  draw();
}

/**
 * The episodes a radio play series lacks, each with the reason: loading, found on an indexer, still to
 * come, out but not loaded, or a gap the publisher does not list (probably never released).
 */
function missingEpisodes(s) {
  const pub = s.publisher || {};
  const listed = new Map((pub.episodes || []).map((e) => [String(e.n), e]));
  const out = new Map();
  const missing = s.checkedAt ? 'notfound' : 'unsearched'; // not among the last search's hits, or never searched
  const add = (n, x) => out.set(String(n), { ...out.get(String(n)), n: String(n), ...x });
  for (const n of s.gaps || []) add(n, { state: pub.checkedAt && !listed.has(String(n)) ? 'unlisted' : missing });
  for (const e of pub.newer || []) add(e.n, { state: missing });
  for (const e of pub.coming || []) add(e.n, { state: 'coming', date: e.date });
  for (const m of s.missing || []) add(m.n, { state: m.state === 'found' ? 'found' : 'loading', title: m.title });
  for (const x of s.sab || []) add(x.n, x); // what SABnzbd says now wins over the last search
  for (const g of out.values()) g.title = listed.get(g.n)?.title || g.title || '';
  return [...out.values()];
}

/** The releases of one missing episode in a dialog; the picked one goes to SABnzbd */
async function pickRelease(s, g, reload) {
  const title = `${t('library.episode', { n: g.n })}${g.title ? ' · ' + g.title : ''}`;
  const d = modal(title, `<div class="panel releases" data-rels><div class="rel">${spinner}<div class="name">${esc(t('rel.searching'))}</div></div></div>`);
  const box = d.querySelector('[data-rels]');
  let rels;
  try { rels = await api(`/api/me/library/radio/releases?key=${encodeURIComponent(s.key)}&n=${encodeURIComponent(g.n)}`); } catch (e) { box.innerHTML = `<div class="rel"><div></div><div class="name">${esc(errText(e))}</div></div>`; return; }
  box.innerHTML = rels.length ? releaseRows(rels, t('rel.download')) : `<div class="rel"><div></div><div class="name">${esc(t('rel.none'))}</div></div>`;
  box.querySelectorAll('[data-guid]').forEach((btn) => btn.addEventListener('click', () => busy(btn, async () => {
    try {
      await post('/api/me/library/radio/grab', { guid: btn.dataset.guid });
      toast(t('toast.started'), 'ok');
      d.remove();
      await reload();
    } catch (e) { toast(errText(e), 'err'); }
  })));
}

/** One library series: its books in part order with the part on the cover, and the way to the missing ones */
let poll = null;
export async function pageLibrarySeries(key, { quiet = false } = {}) {
  clearTimeout(poll);
  const v = view();
  if (!quiet) v.innerHTML = `<div class="grid">${'<div class="skel skel-card"></div>'.repeat(8)}</div>`;
  let s;
  try { s = (cache || await load()).find((x) => x.key === key) || (await load()).find((x) => x.key === key); } catch (e) { v.innerHTML = empty(icon.warn, errText(e)); return; }
  if (!s) { location.hash = '#/lists'; return; }
  const radio = s.kind === 'radio';
  const audible = s.followName || s.link || s.name;
  const reload = async () => { cache = null; await pageLibrarySeries(key); };
  // radio play or audiobook: guessed from the folders, set here by hand
  const kindSwitch = isAdmin() ? `<div class="kind-switch"><span class="muted">${esc(t('library.kind'))}</span><div class="tabs" role="group" aria-label="${esc(t('library.kind'))}">${['book', 'radio'].map((k) => `<a href="#" data-kind="${k}" class="${s.kind === k ? 'on' : ''}">${esc(t('library.kindAs.' + k))}</a>`).join('')}</div><small class="muted">${esc(t('library.kindHint'))}</small></div>` : '';
  const pub = s.publisher || {};
  const ghosts = radio ? missingEpisodes(s) : [];
  const counts = ghosts.reduce((o, g) => ({ ...o, [g.state]: (o[g.state] || 0) + 1 }), {});
  // search and publisher page: folded away, the grid shows what they found
  const radioPart = radio ? `
    <details class="panel lists-card radio-tools">
      <summary>${esc(t('library.tools'))}${s.checkedAt ? ` <small class="muted">· ${esc(t('library.checkedAt', { d: date(s.checkedAt) }))}</small>` : ''}</summary>
      ${isAdmin() ? `<div class="btn-row"><button class="btn btn-sm btn-ghost" data-search>${icon.search}${esc(t('library.searchNow'))}</button></div>
      <form class="field" data-publisher><span>${esc(t('library.publisher'))}</span><div class="btn-row"><input type="url" name="url" value="${esc(pub.url || '')}" placeholder="https://shop.holysoft.de/serien/…"><button class="btn btn-sm btn-ghost">${esc(t('settings.save'))}</button></div><small>${esc(t('library.publisherHint'))}${pub.checkedAt ? ' · ' + esc(t('library.publisherListed', { n: pub.count })) : ''}</small></form>` : ''}
    </details>` : '';
  const bookCard = (b) => `<a class="card" href="${b.asin && /^[A-Z0-9]{10}$/.test(b.asin) ? '#/book/' + b.asin : radio ? '#/library-series?key=' + encodeURIComponent(key) : '#/list?kind=series&name=' + encodeURIComponent(audible)}" title="${esc(b.title)}">
      <div class="cover-box"><img class="cover" src="${esc(cover(b.id))}" alt="" loading="lazy">${b.seq !== null ? `<span class="seq-badge">#${esc(b.seq)}</span>` : ''}${radio ? badge({ state: 'available' }) : ''}</div>
      <div class="card-meta"><div class="t">${esc(b.title)}</div><div class="a">${esc(b.author)}</div></div></a>`;
  // an admin opens a missing episode to pick its release by hand (one in SABnzbd already is not offered)
  const pickable = (g) => isAdmin() && !['loading', 'processing'].includes(g.state);
  const ghostCard = (g) => `<${pickable(g) ? `a href="#" data-ep="${esc(g.n)}"` : 'div'} class="card ep-ghost" title="${esc(g.title || t('library.episode', { n: g.n }))}">
      <div class="cover-box">${s.books[0] ? `<img class="cover" src="${esc(cover(s.books[0].id))}" alt="" loading="lazy">` : '<div class="cover"></div>'}<span class="seq-badge">#${esc(g.n)}</span><span class="badge b-ep-${g.state}">${esc(t('library.ep.' + g.state))}${g.state === 'loading' ? ` ${Math.round(g.progress)} %` : ''}</span>${g.state === 'loading' ? `<span class="ep-progress" style="--p:${Number(g.progress) || 0}%"></span>` : ''}</div>
      <div class="card-meta"><div class="t">${esc(g.title || t('library.episode', { n: g.n }))}</div><div class="a">${esc(g.date ? t('library.publisherDate', { d: date(g.date) }) : (g.state === 'loading' && g.timeleft ? t('library.ep.timeleft', { t: g.timeleft }) : t('library.ep.' + g.state + 'Hint')))}</div></div></${pickable(g) ? 'a' : 'div'}>`;
  // owned and missing episodes in one row of numbers; books without a number at the end
  const grid = [...s.books.map((b) => [b.seq, bookCard(b)]), ...ghosts.map((g) => [g.n, ghostCard(g)])]
    .sort((a, b) => (a[0] === null ? Infinity : Number(a[0])) - (b[0] === null ? Infinity : Number(b[0]))).map((x) => x[1]).join('');
  v.innerHTML = `<p><a class="muted" href="#/lists${radio ? '?tab=radio' : ''}">← ${esc(t(radio ? 'lists.tab.radio' : 'lists.tab.library'))}</a></p>
    <div class="page-head"><h1 class="page-title">${esc(s.name)}</h1>
      ${radio ? '' : `<a class="btn btn-sm btn-primary" href="#/list?kind=series&name=${encodeURIComponent(audible)}">${icon.search}${esc(t('library.allParts'))}</a>`}</div>
    ${kindSwitch}
    ${!radio || isAdmin() ? `<label class="toggle"><input type="checkbox" data-follow-series ${s.followName ? 'checked' : ''}><span class="switch"></span><span><b>${esc(t(radio ? 'library.followRadio' : 'library.followBook'))}</b><small>${esc(t(radio ? 'library.followRadioHint' : 'library.followBookHint'))}</small></span></label>` : ''}
    <p class="muted">${esc(t(radio ? 'library.episodesOwned' : 'library.books', { n: s.books.length }))}${s.followName ? ' · ' + esc(t('follow.following')) : ''}${!radio && s.newCount ? ' · ' + esc(t('library.new', { n: s.newCount })) : ''}${Object.entries(counts).map(([k, n]) => ' · ' + esc(t('library.count.' + k, { n }))).join('')}</p>
    ${radioPart}
    <div class="grid">${grid}</div>
    ${!radio && s.missing?.length ? `<section class="row"><div class="row-head"><h2>${esc(t('library.missing'))}<span class="row-count">${s.missing.length}</span></h2></div>
      <div class="grid">${s.missing.map((b) => card(b, audible)).join('')}</div></section>` : ''}`;
  v.querySelectorAll('[data-kind]').forEach((a) => a.addEventListener('click', async (e) => {
    e.preventDefault();
    const kind = a.dataset.kind;
    if (kind === s.kind) return;
    try {
      // back to what the folders say: no setting needed
      await api('/api/me/library/kind', { method: 'PUT', body: JSON.stringify({ key, kind: kind === s.autoKind ? '' : kind, name: s.name }) });
      toast(t('library.kindSet', { name: s.name, kind: t('library.kindAs.' + kind) }), 'ok');
      await reload();
    } catch (err) { toast(errText(err), 'err'); }
  }));
  v.querySelector('[data-search]')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    try { await api('/api/me/library/radio', { method: 'POST', body: JSON.stringify({ key, grab: !!s.followName }) }); await reload(); } catch (err) { toast(errText(err), 'err'); }
  }));
  // while SABnzbd works on an episode, the page follows it every 5 s (no skeleton in between)
  if (ghosts.some((g) => g.state === 'loading' || g.state === 'processing')) {
    const here = location.hash;
    poll = setTimeout(() => { if (location.hash === here) { cache = null; pageLibrarySeries(key, { quiet: true }); } }, 5000);
  }
  v.querySelectorAll('[data-ep]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    const g = ghosts.find((x) => x.n === a.dataset.ep);
    pickRelease(s, g, reload);
  }));
  v.querySelector('[data-publisher]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(e.currentTarget.querySelector('button'), async () => {
      try {
        const r = await api('/api/me/library/source', { method: 'PUT', body: JSON.stringify({ key, url: e.target.url.value.trim() }) });
        if (r.url) toast(t('library.publisherSaved', { n: r.episodes.length }), 'ok');
        await reload();
      } catch (err) { toast(errText(err), 'err'); }
    });
  });
  v.querySelector('[data-follow-series]')?.addEventListener('change', async (e) => {
    const box = e.currentTarget, on = box.checked;
    box.disabled = true;
    try {
      await api('/api/me/library/follow', { method: 'PUT', body: JSON.stringify({ key, on }) });
      toast(t(on ? 'follow.done' : 'library.unfollowed', { name: s.name }), 'ok');
      await reload();
    } catch (err) { box.checked = !on; box.disabled = false; toast(errText(err), 'err'); }
  });
}
