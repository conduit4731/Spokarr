// Fork: Lists → Library, the series of the Audiobookshelf library as Audiobookshelf shows them
import { t } from '../i18n.js';
import { api, card, empty, errText, esc, icon, view } from '../lib.js';

const cover = (id) => `/api/library/cover/${encodeURIComponent(id)}`;
let cache = null; // the list of one visit: the series page reads it again without asking the server

const load = async () => (cache = await api('/api/me/library'));

/** A series as a stack of its first covers, its name and how many books - like Audiobookshelf's shelf */
export const seriesCard = (s) => `<a class="series-card" href="#/library-series?key=${encodeURIComponent(s.key)}" title="${esc(s.name)}">
  <div class="series-stack">${s.books.slice(0, 4).map((b, i) => `<img src="${esc(cover(b.id))}" alt="" loading="lazy" style="--i:${i}">`).join('')}
    <span class="series-count">${s.books.length}</span>${s.newCount ? `<span class="series-new">${esc(t('library.new', { n: s.newCount }))}</span>` : ''}</div>
  <div class="card-meta"><div class="t">${esc(s.name)}</div><div class="a">${esc(s.books[0]?.author || '')}</div></div>
</a>`;

export async function libraryTab(v, head) {
  let list;
  try { list = await load(); } catch (e) { v.innerHTML = head + empty(icon.warn, errText(e)); return; }
  v.innerHTML = head + (list.length
    ? `<div class="sortbar"><label class="field"><span>${esc(t('library.filter'))}</span><input type="search" data-filter placeholder="${esc(t('library.filterHint'))}"></label></div>
       <p class="muted" data-n>${esc(t('library.count', { n: list.length }))}</p><div class="series-grid">${list.map(seriesCard).join('')}</div>`
    : empty(icon.list, t('library.empty')));
  v.querySelector('[data-filter]')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    const shown = list.filter((s) => !q || s.name.toLowerCase().includes(q) || s.books.some((b) => b.author.toLowerCase().includes(q)));
    v.querySelector('.series-grid').innerHTML = shown.map(seriesCard).join('');
    v.querySelector('[data-n]').textContent = t('library.count', { n: shown.length });
  });
}

/** One library series: its books in part order with the part on the cover, and the way to the missing ones */
export async function pageLibrarySeries(key) {
  const v = view();
  v.innerHTML = `<div class="grid">${'<div class="skel skel-card"></div>'.repeat(8)}</div>`;
  let s;
  try { s = (cache || await load()).find((x) => x.key === key) || (await load()).find((x) => x.key === key); } catch (e) { v.innerHTML = empty(icon.warn, errText(e)); return; }
  if (!s) { location.hash = '#/lists?tab=library'; return; }
  const audible = s.followName || s.name;
  v.innerHTML = `<p><a class="muted" href="#/lists?tab=library">← ${esc(t('lists.tab.library'))}</a></p>
    <div class="page-head"><h1 class="page-title">${esc(s.name)}</h1>
      <a class="btn btn-sm btn-primary" href="#/list?kind=series&name=${encodeURIComponent(audible)}">${icon.search}${esc(t('library.allParts'))}</a></div>
    <p class="muted">${esc(t('library.books', { n: s.books.length }))}${s.followName ? ' · ' + esc(t('follow.following')) : ''}${s.newCount ? ' · ' + esc(t('library.new', { n: s.newCount })) : ''}</p>
    <div class="grid">${s.books.map((b) => `<a class="card" href="${b.asin && /^[A-Z0-9]{10}$/.test(b.asin) ? '#/book/' + b.asin : '#/list?kind=series&name=' + encodeURIComponent(audible)}" title="${esc(b.title)}">
      <div class="cover-box"><img class="cover" src="${esc(cover(b.id))}" alt="" loading="lazy">${b.seq !== null ? `<span class="seq-badge">#${esc(b.seq)}</span>` : ''}</div>
      <div class="card-meta"><div class="t">${esc(b.title)}</div><div class="a">${esc(b.author)}</div></div></a>`).join('')}</div>
    ${s.missing?.length ? `<section class="row"><div class="row-head"><h2>${esc(t('library.missing'))}<span class="row-count">${s.missing.length}</span></h2></div>
      <div class="grid">${s.missing.map((b) => card(b, audible)).join('')}</div></section>` : ''}`;
}
