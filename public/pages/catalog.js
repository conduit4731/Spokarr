// Discover and search
import { t } from '../i18n.js';
import { api, busy, card, del, empty, errText, esc, icon, post, skeletonRow, toast, view } from '../lib.js';
import { manualHint, openManualRequest } from './manual.js';
import { can } from '../session.js';

const SORT_KEYS = ['popular', 'hot', 'new', 'rating', 'old', 'long'];
// Author/narrator/keyword lists: the API sorts these itself, and a date or length sort is exact
// because the query is already scoped.
const LIST_SORT_KEYS = ['popular', 'new', 'rating', 'old', 'long', 'title'];
const SERIES_SORT_KEYS = ['part', ...LIST_SORT_KEYS];
const SEARCH_SORT_KEYS = ['relevance', 'popular', 'new', 'rating', 'old', 'long'];

// Same look as in the settings: label above the select
const sortField = (current, attr, keys = SORT_KEYS) => `
  <label class="field">
    <span>${esc(t('discover.sort'))}</span>
    <select ${attr}>
      ${keys.map((k) => `<option value="${k}" ${k === current ? 'selected' : ''}>${esc(t('sort.' + k))}</option>`).join('')}
    </select>
  </label>`;

const chipBar = (genres, active = '') => (genres && genres.length ? `
  <section class="row row-chips">
    <div class="row-head"><h2>${esc(t('discover.genres'))}</h2></div>
    <div class="chips">${genres.map((g) => `
      <a class="chip${g === active ? ' chip-active' : ''}" href="#/search?genre=${encodeURIComponent(g)}">${esc(g)}</a>`).join('')}
    </div>
  </section>` : '');

/**
 * A page answers after its requests return. The user may have moved on by then (typed on in the search
 * field, clicked another link): the late answer must not replace the page they are on now (#116).
 */
const leftPage = (here) => location.hash !== here;

export async function pageDiscover(sort = '') {
  const here = location.hash;
  const v = view();
  v.innerHTML = [t('row.popular'), t('row.new')].map(skeletonRow).join('');
  const [rows, cfg, mine] = await Promise.all([
    api('/api/discover' + (sort ? '?sort=' + encodeURIComponent(sort) : '')),
    api('/api/config').catch(() => ({ genres: [], genreSort: 'popular' })),
    api('/api/me/rows').catch(() => []),
  ]);
  if (leftPage(here)) return;
  const current = sort || cfg.genreSort || 'popular';
  // personal rows (followed authors/series, reading list) first; they lead to "My lists"
  const personal = mine.filter((r) => r.items.length).map((r) => `
    <section class="row">
      <div class="row-head"><h2><a href="#/lists">${esc(t('row.' + r.id))}<span class="row-count">${r.items.length}</span></a></h2></div>
      <div class="scroller">${r.items.map(card).join('')}</div>
    </section>`).join('');
  const body = personal + rows.filter((r) => r.items.length).map((r) => `
    <section class="row">
      <div class="row-head"><h2><a href="#/row/${encodeURIComponent(r.id)}">${esc(r.title || t('row.' + r.id))}<span class="row-count">${r.items.length}</span></a></h2></div>
      <div class="scroller">${r.items.map(card).join('')}</div>
    </section>`).join('');
  // The sort control only applies to the genre rows - "Popular" and "New releases" are fixed rows,
  // so on an installation without genres it would be a control that does nothing.
  v.innerHTML = ((cfg.genres || []).length ? `<div class="sortbar">${sortField(current, 'data-discover-sort')}</div>` : '') +
    chipBar(cfg.genres || []) + (body || empty(icon.warn, t('discover.unavailable')));
  v.querySelector('[data-discover-sort]')?.addEventListener('change', (e) => {
    location.hash = discoverHash(e.target.value, cfg.genreSort);
  });
}
/**
 * The address for a sort on Discover. Without ?sort the admin's default applies, so only that one may
 * be left out: "popular" with another default led back to the default, and on #/ nothing reloaded (#108)
 */
export const discoverHash = (sort, defaultSort) => (sort === (defaultSort || 'popular') ? '#/' : '#/?sort=' + encodeURIComponent(sort));

const LIST_TITLES = { author: 'list.byAuthor', narrator: 'list.byNarrator', series: 'list.series' };

/** All books of one author or narrator, or the parts of a series (sorted by part). */
export async function pageList(kind, name, sort = '') {
  const here = location.hash;
  const v = view();
  const titleKey = LIST_TITLES[kind];
  if (!titleKey || !name) { location.hash = '#/'; return; }
  const isSeries = kind === 'series';
  const keys = isSeries ? SERIES_SORT_KEYS : LIST_SORT_KEYS;
  const current = sort || (isSeries ? 'part' : 'popular');
  v.innerHTML = `<div class="grid">${'<div class="skel skel-card"></div>'.repeat(12)}</div>`;
  let res;
  try {
    res = await api(`/api/list?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(name)}&sort=${encodeURIComponent(current)}`);
  } catch (e) {
    if (!leftPage(here)) v.innerHTML = empty(icon.warn, errText(e));
    return;
  }
  if (leftPage(here)) return;
  const items = res.items || [];
  const back = `#/list?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(name)}`;
  const followable = kind === 'author' || kind === 'series' || kind === 'narrator'; // fork: narrators too
  v.innerHTML = `<div class="page-head"><h1 class="page-title">${esc(t(titleKey, { name }))}</h1>${followable ? '<div class="follow-box" data-follow></div>' : ''}</div>`
    + `<div class="sortbar">${sortField(current, 'data-list-sort', keys)}</div>`
    + (items.length
      ? `<p class="muted">${items.length} ${esc(t('search.results'))}</p><div class="grid">${items.map((b) => card(b, isSeries ? name : '')).join('')}</div>`
      : empty(icon.search, t('search.none')));
  v.querySelector('[data-list-sort]').addEventListener('change', (e) => {
    location.hash = `${back}&sort=${encodeURIComponent(e.target.value)}`;
  });
  if (followable) followBox(v.querySelector('[data-follow]'), kind, name);
  if (isSeries) linkBox(v, name, here); // admins only: for others the list is refused and nothing shows
}

// fork: "I have this series already, under another name" - links it to a series of the library
async function linkBox(v, name, here) {
  let list;
  try { list = await api('/api/library/series'); } catch { return; }
  if (leftPage(here) || !v.querySelector('.sortbar')) return;
  const cur = list.find((s) => same(s.link, name));
  const box = document.createElement('form');
  box.className = 'sortbar link-box';
  box.innerHTML = `<label class="field"><span>${esc(t('link.label'))}</span><select name="key"><option value="">${esc(t('link.none'))}</option>${list.map((s) => `<option value="${esc(s.key)}" ${s === cur ? 'selected' : ''}>${esc(s.name)}${s.link && s !== cur ? ' (' + esc(s.link) + ')' : ''}</option>`).join('')}</select></label><button class="btn btn-ghost">${esc(t('link.save'))}</button>`;
  v.querySelector('.sortbar')?.after(box);
  // "not linked" with no link to remove would do nothing: the button only works when there is something to change
  const btn = box.querySelector('button'), sync = () => { btn.disabled = !box.key.value && !cur; };
  box.key.addEventListener('change', sync); sync();
  box.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(box.querySelector('button'), async () => {
      try {
        const key = box.key.value;
        if (key) await api('/api/library/link', { method: 'PUT', body: JSON.stringify({ key, audible: name }) });
        else if (cur) await api('/api/library/link', { method: 'PUT', body: JSON.stringify({ key: cur.key, audible: '' }) });
        toast(key ? t('link.done', { name: list.find((s) => s.key === key).name }) : t('link.removed'), 'ok');
      } catch (err) { toast(errText(err), 'err'); }
    });
  });
}

const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** Follow button for an author or series, plus "request new books automatically" */
async function followBox(box, kind, name) {
  let f = (await api('/api/me/follows').catch(() => [])).find((x) => x.kind === kind && same(x.name, name)) || null;
  const draw = () => {
    box.innerHTML = f
      ? `<button class="btn btn-sm btn-ghost" data-unfollow>${icon.check}${esc(t('follow.following'))}</button>
         ${can('request') ? `<label class="mini-toggle"><input type="checkbox" data-auto ${f.auto ? 'checked' : ''}><span>${esc(t('follow.auto'))}</span></label>` : ''}`
      : `<button class="btn btn-sm btn-primary" data-dofollow>${icon.plus}${esc(t('follow.follow'))}</button>`;
    box.querySelector('[data-dofollow]')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
      try { f = await post('/api/me/follows', { kind, name }); toast(t('follow.done', { name }), 'ok'); draw(); } catch (err) { toast(errText(err), 'err'); }
    }));
    box.querySelector('[data-unfollow]')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
      try { await del('/api/me/follows/' + f.id); f = null; draw(); } catch (err) { toast(errText(err), 'err'); }
    }));
    box.querySelector('[data-auto]')?.addEventListener('change', async (e) => {
      try { f = await post('/api/me/follows', { kind, name, auto: e.target.checked }); toast(t(f.auto ? 'follow.autoOn' : 'follow.autoOff'), 'ok'); } catch (err) { toast(errText(err), 'err'); }
    });
  };
  draw();
}

/**
 * One Discover row as a page of its own – reached by clicking the row heading. Genre rows keep the
 * sort picker, the other rows are fixed (best sellers / new releases / keyword).
 */
export async function pageRow(id, sort = '') {
  const here = location.hash;
  const v = view();
  const isGenre = /^genre/.test(id);
  const cfg = await api('/api/config').catch(() => ({ genreSort: 'popular' }));
  if (leftPage(here)) return;
  const current = sort || cfg.genreSort || 'popular';
  const skeletons = `<div class="grid">${'<div class="skel skel-card"></div>'.repeat(12)}</div>`;
  v.innerHTML = skeletons;
  let row;
  try {
    row = await api(`/api/row/${encodeURIComponent(id)}` + (isGenre ? '?sort=' + encodeURIComponent(current) : ''));
  } catch (e) {
    if (!leftPage(here)) v.innerHTML = empty(icon.warn, errText(e));
    return;
  }
  if (leftPage(here)) return;
  const title = row.title || t('row.' + row.id);
  v.innerHTML = `<h1 class="page-title">${esc(title)}</h1>`
    + (isGenre ? `<div class="sortbar">${sortField(current, 'data-row-sort')}</div>` : '')
    + (row.items.length
      ? `<p class="muted">${row.items.length} ${esc(t('search.results'))}</p><div class="grid">${row.items.map(card).join('')}</div>`
      : empty(icon.search, t('search.none')));
  const sel = v.querySelector('[data-row-sort]');
  if (sel) sel.addEventListener('change', (e) => { location.hash = `#/row/${encodeURIComponent(id)}?sort=${encodeURIComponent(e.target.value)}`; });
}

export async function pageSearch(q, genre = '', sort = '') {
  const here = location.hash;
  const v = view();
  const input = document.getElementById('searchInput');
  // The search runs on the trimmed text while the person is still typing ("harry " after a short pause):
  // writing that back removed the space, and the next word was glued on ("harrypotter")
  if (input.value.trim() !== q) input.value = q;
  const cfg = await api('/api/config').catch(() => ({ genres: [] }));
  if (leftPage(here)) return;
  const chips = chipBar(cfg.genres || [], genre);
  const current = sort || (genre ? 'popular' : 'relevance');
  if (!q && !genre) {
    v.innerHTML = chips + empty(icon.search, t('search.prompt'));
    if (matchMedia('(max-width: 1023px)').matches) input.focus();
    return;
  }
  const title = q && genre ? t('search.titleForGenre', { q, g: genre })
    : genre ? t('search.byGenre', { g: genre }) : t('search.titleFor', { q });
  const head = `<h1 class="page-title">${esc(title)}</h1>${chips}` +
    `<div class="sortbar">${sortField(current, 'data-search-sort', genre ? SORT_KEYS : SEARCH_SORT_KEYS)}</div>`;
  v.innerHTML = head + `<div class="grid">${'<div class="skel skel-card"></div>'.repeat(12)}</div>`;
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (genre) params.set('genre', genre);
  params.set('sort', current);
  const items = await api('/api/search?' + params.toString());
  if (leftPage(here)) return;
  v.innerHTML = head.replace('</h1>', `</h1>`) +
    (items.length
      ? `<p class="muted">${items.length} ${esc(t('search.results'))}</p><div class="grid">${items.map(card).join('')}</div>`
      : empty(icon.search, t('search.none')))
    + (q && can('request') ? manualHint() : '');
  v.querySelector('[data-manual]')?.addEventListener('click', () => openManualRequest({ title: q }));
  const sel = v.querySelector('[data-search-sort]');
  if (sel) sel.addEventListener('change', (e) => {
    const p = new URLSearchParams({ sort: e.target.value });
    if (q) p.set('q', q);
    if (genre) p.set('genre', genre);
    location.hash = '#/search?' + p.toString();
  });
}
