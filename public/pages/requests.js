// Requests list with filters, approval and retry
import { t } from '../i18n.js';
import { api, avatar, badge, busy, confirmDialog, coverOf, del, empty, errText, esc, icon, msgText, post, since, size, toast, view, when } from '../lib.js';
import { openManualRequest } from './manual.js';
import { can, session } from '../session.js';

let timer = null;
let filter = 'all';
let order = 'new';
// the 5-second refresh redraws only when something shown changed and no click on the page is still at work:
// each redraw dropped the keyboard focus and re-enabled a busy Approve, so a second click gave "already requested" (#275)
let drawn = '';
const running = []; // the buttons (as selectors) whose click is still at work
export const stopRequests = () => clearTimeout(timer);

// Order of the list; the filter above decides which requests are shown, this decides their order.
const STATUS_ORDER = ['pending', 'downloading', 'processing', 'available', 'not_found', 'failed', 'declined'];
const ORDERS = {
  new: (a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')),
  old: (a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')),
  title: (a, b) => String(a.book?.title || '').localeCompare(String(b.book?.title || ''), 'de'),
  status: (a, b) => (STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status))
    || String(b.createdAt || '').localeCompare(String(a.createdAt || '')),
};

const FILTERS = {
  all: () => true,
  pending: (r) => r.status === 'pending',
  active: (r) => ['downloading', 'processing'].includes(r.status) && !r.stalled,
  available: (r) => r.status === 'available',
  problems: (r) => ['not_found', 'failed', 'declined'].includes(r.status) || r.stalled,
  mine: (r) => r.requestedBy?.id === session.user.id,
};

export async function pageRequests(quiet = false, poll = false) {
  // every filter/sort click and every approve/decline/delete renders the page again: stop the running
  // poll first, or each click added another 5-second polling chain (#71)
  clearTimeout(timer);
  const v = view();
  const manager = can('manageRequests');
  if (!manager && filter === 'mine') filter = 'all';
  if (!quiet) v.innerHTML = `<h1 class="page-title">${esc(t('req.title'))}</h1><div class="req-list">${'<div class="skel" style="height:120px"></div>'.repeat(3)}</div>`;
  let list, radio;
  try {
    // fork: radio play episodes are no requests, but what SABnzbd loads of them shows here too
    [list, radio] = await Promise.all([api('/api/requests'), manager ? api('/api/radio/downloads').catch(() => []) : []]);
  } catch (e) {
    // a background refresh that fails (Spokarr restarting, a network blip) keeps the page and tries again;
    // before, the first failure ended the updates for good. Signed out (401): the login page takes over.
    if (!quiet) throw e;
    if (e?.status !== 401 && location.hash === '#/requests') timer = setTimeout(() => location.hash === '#/requests' && pageRequests(true, true), 5000);
    return;
  }
  if (location.hash !== '#/requests') return;
  if (manager) globalThis.dispatchEvent?.(new CustomEvent('spokarr:pending', { detail: list.filter(FILTERS.pending).length }));
  const keys = manager ? Object.keys(FILTERS) : ['all', 'pending', 'active', 'available', 'problems'];
  const count = (k) => list.filter(FILTERS[k]).length;
  const shown = list.filter(FILTERS[filter]).sort(ORDERS[order] || ORDERS.new);
  const html = `
    <div class="page-head"><h1 class="page-title">${esc(t('req.title'))}</h1>${can('request') ? `<button class="btn btn-ghost" id="manualBtn">${icon.plus}${esc(t('manual.open'))}</button>` : ''}</div>
    <div class="chips">${keys.map((k) => `<button class="chip ${k === filter ? 'on' : ''}" data-filter="${k}">${esc(t('req.filter.' + k))}<span>${count(k)}</span></button>`).join('')}</div>
    ${shown.length ? `<div class="sortbar"><label class="field"><span>${esc(t('discover.sort'))}</span><select data-order>${['new', 'old', 'title', 'status'].map((k) => `<option value="${k}" ${k === order ? 'selected' : ''}>${esc(t('req.order.' + k))}</option>`).join('')}</select></label></div>` : ''}
    ${radioSection(radio)}
    ${shown.length ? `<div class="req-list">${shown.map((r) => item(r, manager)).join('')}</div>` : empty(icon.book, t('req.empty'))}`;
  if (!poll || (!running.length && html !== drawn)) draw(v, html);
  if (list.some((r) => ['downloading', 'processing'].includes(r.status)) || radio.some((x) => x.state !== 'failed')) {
    clearTimeout(timer); // a render that started while this one waited for the list
    timer = setTimeout(() => location.hash === '#/requests' && pageRequests(true, true), 5000);
  }
}

// fork: the radio play episodes in SABnzbd, each with its state and how far it is
const radioSection = (list) => (list.length ? `<section class="panel lists-card radio-dl"><h2>${esc(t('req.radio'))}<span class="row-count">${list.length}</span></h2><ul class="open-list">${list.map((x) => `
  <li><a href="#/library-series?key=${encodeURIComponent(x.key)}"><b>${esc(x.series)}</b> · ${esc(t('library.episode', { n: x.n }))}${x.title ? ' · ' + esc(x.title) : ''}</a>
    <span class="badge b-ep-${x.state}">${esc(t('library.ep.' + x.state))}${x.state === 'loading' ? ` ${Math.round(x.progress)} %` : ''}${x.state === 'loading' && x.timeleft ? ` · ${esc(t('library.ep.timeleft', { t: x.timeleft }))}` : ''}</span>
    ${x.state === 'loading' ? `<span class="ep-progress" style="--p:${Number(x.progress) || 0}%"></span>` : ''}</li>`).join('')}</ul></section>` : '');

// a click that waits for Spokarr: no redraw until it is done, then the last one to finish draws the page again
async function act(sel, fn) {
  running.push(sel);
  try { await fn(); } finally { running.splice(running.indexOf(sel), 1); }
  if (!running.length) pageRequests(true);
}

const FOCUS_KEYS = ['filter', 'order', 'approve', 'decline', 'del'];

function draw(v, html) {
  // the control that had the keyboard focus gets it back after the redraw (#275)
  const f = v.querySelector(':focus');
  const k = f && FOCUS_KEYS.find((x) => x in (f.dataset || {}));
  const again = f?.id ? '#' + f.id : k ? `[data-${k}="${f.dataset[k]}"]` : null;
  drawn = html;
  v.innerHTML = html;
  if (again) v.querySelector(again)?.focus();
  // a filter or sort click redraws at once: a button whose click is still at work stays disabled, or a second
  // click on Approve gave "already requested" (#275)
  running.forEach((sel) => v.querySelectorAll(sel).forEach((b) => { b.disabled = true; }));

  v.querySelector('[data-order]')?.addEventListener('change', (e) => { order = e.target.value; pageRequests(true); });
  v.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.filter; pageRequests(true); }));
  v.querySelector('#manualBtn')?.addEventListener('click', () => openManualRequest());
  v.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog(t('req.removeConfirm')))) return;
    await act(`[data-del="${b.dataset.del}"]`, async () => {
      try { await del('/api/requests/' + b.dataset.del); } catch (e) { toast(errText(e), 'err'); }
    });
  }));
  v.querySelectorAll('[data-approve]').forEach((b) => b.addEventListener('click', () => busy(b, () => act(`[data-approve="${b.dataset.approve}"]`, async () => {
    try {
      const r = await post(`/api/requests/${b.dataset.approve}/approve`);
      const ok = r.status === 'downloading' && !r.stalled;
      toast(ok ? t('toast.approved') : (msgText(r.message) || t('toast.noMatch')), ok ? 'ok' : 'err');
    } catch (e) { toast(errText(e), 'err'); }
  }))));
  v.querySelectorAll('[data-decline]').forEach((b) => b.addEventListener('click', () => busy(b, () => act(`[data-decline="${b.dataset.decline}"]`, async () => {
    try { await post(`/api/requests/${b.dataset.decline}/decline`); toast(t('toast.declined')); } catch (e) { toast(errText(e), 'err'); }
  }))));
}

function item(r, manager) {
  const cover = esc(coverOf(r.book));
  const actions = [];
  if (manager && r.status === 'pending') {
    actions.push(`<button class="btn btn-sm btn-green" data-approve="${r.id}">${icon.check}${esc(t('book.approve'))}</button>`);
    actions.push(`<button class="btn btn-sm btn-ghost" data-decline="${r.id}">${icon.x}${esc(t('book.decline'))}</button>`);
  }
  if (manager && (['not_found', 'failed'].includes(r.status) || r.stalled)) {
    actions.push(`<button class="btn btn-sm btn-ghost" data-approve="${r.id}">${icon.refresh}${esc(t('req.retry'))}</button>`);
  }
  const mayDelete = manager || (r.requestedBy?.id === session.user.id && !['downloading', 'processing'].includes(r.status));
  if (mayDelete) actions.push(`<button class="btn btn-sm btn-ghost" data-del="${r.id}" title="${esc(t('req.remove'))}" aria-label="${esc(t('req.remove'))}">${icon.trash}</button>`);
  return `
    <div class="panel req">
      <div class="req-bg" style="background-image:url('${cover}')"></div>
      <a href="#/book/${r.asin}"><img src="${cover}" alt=""></a>
      <div class="req-main">
        <a href="#/book/${r.asin}" class="t">${esc(r.book.title)}</a>
        <div class="a">${esc(r.book.authors.join(', '))}${r.book.narrators.length ? ' · ' + esc(t('book.narratedBy')) + ' ' + esc(r.book.narrators.join(', ')) : ''}</div>
        <div class="m">
          ${r.requestedBy ? `<span class="who">${avatar(r.requestedBy.username, 'xs')}${esc(r.requestedBy.username)}</span>` : ''}
          <span>${esc(t('req.requested', { t: since(r.createdAt) }))}</span>
          ${r.message ? `<span>${esc(msgText(r.message))}</span>` : ''}
          ${r.nextSearch && r.message?.code !== 'not_released' ? `<span>${esc(t('req.nextSearch', { t: when(r.nextSearch) }))}</span>` : ''}
          ${r.source ? `<span>${esc(t('req.source.' + r.source))}</span>` : ''}
          ${r.release && manager ? `<span class="rel-name">${esc(r.release.title)}${r.release.size ? ` · ${size(r.release.size)}` : ''}</span>` : ''}
        </div>
      </div>
      <div class="side">
        ${r.stalled ? `<span class="badge b-stalled">${icon.warn}${esc(t('status.stalled'))}</span>` : badge({ state: r.status, progress: r.progress })}
        <div class="side-actions">${actions.join('')}</div>
      </div>
      ${r.status === 'downloading' ? `<div class="progress"><i style="width:${Math.max(2, r.progress)}%"></i></div>` : ''}
    </div>`;
}
