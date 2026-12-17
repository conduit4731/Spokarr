// Fork: Lists → Library, the series of the Audiobookshelf library as Audiobookshelf shows them
import { t } from '../i18n.js';
import { api, busy, card, date, empty, errText, esc, icon, toast, view } from '../lib.js';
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
export async function libraryTab(v, head, extra = () => '') {
  let list;
  try { list = await load(); } catch (e) { v.innerHTML = head + empty(icon.warn, errText(e)); return; }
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

// gaps "1, 2, 3, 7" as "1–3, 7"
const ranges = (nums) => nums.reduce((out, n) => { const last = out[out.length - 1]; if (last && last[1] === n - 1) last[1] = n; else out.push([n, n]); return out; }, [])
  .map(([a, b]) => (a === b ? a : `${a}–${b}`)).join(', ');
const STATE_ICON = { grabbed: 'down', loading: 'down', found: 'search' };

/** One library series: its books in part order with the part on the cover, and the way to the missing ones */
export async function pageLibrarySeries(key) {
  const v = view();
  v.innerHTML = `<div class="grid">${'<div class="skel skel-card"></div>'.repeat(8)}</div>`;
  let s;
  try { s = (cache || await load()).find((x) => x.key === key) || (await load()).find((x) => x.key === key); } catch (e) { v.innerHTML = empty(icon.warn, errText(e)); return; }
  if (!s) { location.hash = '#/lists'; return; }
  const radio = s.kind === 'radio';
  const audible = s.followName || s.name;
  const reload = async () => { cache = null; await pageLibrarySeries(key); };
  // radio play or audiobook: guessed from the folders, set here by hand
  const kindSwitch = isAdmin() ? `<div class="kind-switch"><span class="muted">${esc(t('library.kind'))}</span><div class="tabs" role="group" aria-label="${esc(t('library.kind'))}">${['book', 'radio'].map((k) => `<a href="#" data-kind="${k}" class="${s.kind === k ? 'on' : ''}">${esc(t('library.kindAs.' + k))}</a>`).join('')}</div><small class="muted">${esc(t('library.kindHint'))}</small></div>` : '';
  const pub = s.publisher;
  const epLine = (e) => `<li><span><b>${esc(t('library.episode', { n: e.n }))}</b> · ${esc(e.title)}</span>${e.date ? `<small class="muted">${esc(t('library.publisherDate', { d: date(e.date) }))}</small>` : ''}</li>`;
  const radioPart = radio ? `
    <section class="panel lists-card">
      <h2>${esc(t('library.episodes'))}</h2>
      <p class="muted">${esc(s.gaps?.length ? t('library.gaps', { list: ranges(s.gaps) }) : t('library.noGaps'))}</p>
      ${s.missing?.length ? `<ul class="open-list">${s.missing.map((m) => `<li><span>${icon[STATE_ICON[m.state]] || ''}<b>${esc(t('library.episode', { n: m.n }))}</b> · ${esc(m.title)}</span><small class="muted">${esc(t('library.state.' + m.state))}</small></li>`).join('')}</ul>`
        : `<p class="muted">${esc(s.checkedAt ? t('library.nothingFound') : t('library.notSearched'))}</p>`}
      ${s.checkedAt ? `<p class="muted"><small>${esc(t('library.checkedAt', { d: date(s.checkedAt) }))}</small></p>` : ''}
      ${pub?.newer?.length ? `<h3>${esc(t('library.publisherNew'))}</h3><ul class="open-list">${pub.newer.map(epLine).join('')}</ul>` : ''}
      ${pub?.coming?.length ? `<h3>${esc(t('library.publisherComing'))}</h3><ul class="open-list">${pub.coming.map(epLine).join('')}</ul>` : ''}
      ${pub?.checkedAt && !pub.newer.length && !pub.coming.length ? `<p class="muted">${esc(t('library.publisherNone', { n: pub.count }))}</p>` : ''}
      ${isAdmin() ? `<form class="field" data-publisher><span>${esc(t('library.publisher'))}</span><div class="btn-row"><input type="url" name="url" value="${esc(pub?.url || '')}" placeholder="https://shop.holysoft.de/serien/…"><button class="btn btn-sm btn-ghost">${esc(t('settings.save'))}</button></div><small>${esc(t('library.publisherHint'))}</small></form>` : ''}
      ${isAdmin() ? `<div class="btn-row"><button class="btn btn-sm btn-ghost" data-search>${icon.search}${esc(t('library.searchNow'))}</button></div>` : ''}
    </section>` : '';
  v.innerHTML = `<p><a class="muted" href="#/lists">← ${esc(t('lists.tab.library'))}</a></p>
    <div class="page-head"><h1 class="page-title">${esc(s.name)}</h1>
      ${radio ? '' : `<a class="btn btn-sm btn-primary" href="#/list?kind=series&name=${encodeURIComponent(audible)}">${icon.search}${esc(t('library.allParts'))}</a>`}</div>
    ${kindSwitch}
    ${!radio || isAdmin() ? `<label class="toggle"><input type="checkbox" data-follow-series ${s.followName ? 'checked' : ''}><span class="switch"></span><span><b>${esc(t(radio ? 'library.followRadio' : 'library.followBook'))}</b><small>${esc(t(radio ? 'library.followRadioHint' : 'library.followBookHint'))}</small></span></label>` : ''}
    <p class="muted">${esc(t(radio ? 'library.episodesOwned' : 'library.books', { n: s.books.length }))}${s.followName ? ' · ' + esc(t('follow.following')) : ''}${!radio && s.newCount ? ' · ' + esc(t('library.new', { n: s.newCount })) : ''}</p>
    ${radioPart}
    <div class="grid">${s.books.map((b) => `<a class="card" href="${b.asin && /^[A-Z0-9]{10}$/.test(b.asin) ? '#/book/' + b.asin : radio ? '#/library-series?key=' + encodeURIComponent(key) : '#/list?kind=series&name=' + encodeURIComponent(audible)}" title="${esc(b.title)}">
      <div class="cover-box"><img class="cover" src="${esc(cover(b.id))}" alt="" loading="lazy">${b.seq !== null ? `<span class="seq-badge">#${esc(b.seq)}</span>` : ''}</div>
      <div class="card-meta"><div class="t">${esc(b.title)}</div><div class="a">${esc(b.author)}</div></div></a>`).join('')}</div>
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
