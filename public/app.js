// Spokarr – app shell and router
import { lang, setLang, t } from './i18n.js';
import { api, avatar, empty, errText, esc, icon, langSwitch, post, toast, view } from './lib.js';
import { renderInvite, renderLogin } from './pages/auth.js';
import { pageBook, stopBook } from './pages/book.js';
import { pageDiscover, pageList, pageRow, pageSearch } from './pages/catalog.js';
import { pageLists } from './pages/lists.js';
import { pageLibrarySeries } from './pages/library.js';
import { pageRequests, stopRequests } from './pages/requests.js';
import { pageSettings } from './pages/settings.js';
import { pageUsers } from './pages/users.js';
import { can, isAdmin, session } from './session.js';

const app = document.getElementById('app');
const authRoot = document.getElementById('auth');
const searchInput = document.getElementById('searchInput');

function setActive(name) {
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === name));
}

function applyStaticTexts() {
  document.querySelectorAll('[data-i18n]').forEach((el) => (el.textContent = t(el.dataset.i18n)));
  searchInput.placeholder = t('search.placeholder');
  renderLangSwitches();
}
function renderLangSwitches() {
  document.querySelectorAll('.lang-switch').forEach((el) => (el.innerHTML = langSwitch()));
}
function changeLang(code) {
  if (code === lang) return;
  setLang(code);
  applyStaticTexts();
  renderUserChip();
  if (session.user) { renderUpdate(); route(); } else start();
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('.lang-switch [data-lang]');
  if (!b) return;
  changeLang(b.dataset.lang);
  b.closest('.sheet-back')?.remove();
});

function renderUserChip() {
  const u = session.user;
  document.querySelectorAll('[data-admin]').forEach((el) => (el.hidden = !isAdmin()));
  const absUrl = session.config.absUrl;
  document.querySelectorAll('.abs-link').forEach((a) => { if (absUrl) { a.href = absUrl; a.hidden = false; } else a.hidden = true; });
  const chip = document.getElementById('userChip');
  if (!u) { chip.innerHTML = ''; return; }
  chip.innerHTML = `${avatar(u.username)}<div class="chip-text"><b>${esc(u.username)}</b><small>${esc(u.owner ? t('users.role.owner') : t('users.role.' + u.role))}</small></div>
    <button class="icon-btn" id="logoutBtn" title="${esc(t('nav.signOut'))}" aria-label="${esc(t('nav.signOut'))}">${icon.logout}</button>`;
  chip.querySelector('#logoutBtn').addEventListener('click', signOut);
}

async function signOut() {
  await post('/api/auth/logout').catch(() => {});
  // no automatic SSO redirect on the login page that follows
  try { sessionStorage.setItem('spokarr_signed_out', '1'); } catch { /* private mode */ }
  session.user = null;
  start();
}

// the open More sheet: the button closes it again instead of stacking a second one (#276)
let closeSheet = null;
function moreMenu(fromKey = false) {
  if (closeSheet?.()) return;
  const back = document.createElement('div');
  back.className = 'sheet-back';
  const u = session.user;
  back.innerHTML = `<div class="sheet">
    <div class="sheet-user">${avatar(u.username, 'lg')}<div><b>${esc(u.username)}</b><small>${esc(u.owner ? t('users.role.owner') : t('users.role.' + u.role))}</small></div></div>
    ${session.config.absUrl ? `<a href="${esc(session.config.absUrl)}" target="_blank" rel="noopener">${icon.play}${esc(t('nav.audiobookshelf'))}</a>` : ''}
    <a href="#/lists">${icon.list}${esc(t('nav.lists'))}</a>
    ${isAdmin() ? `<a href="#/users">${icon.book}${esc(t('nav.users'))}</a><a href="#/settings">${icon.edit}${esc(t('nav.settings'))}</a>` : ''}
    <div class="sheet-lang"><span>${esc(t('lang.label'))}</span><div class="lang-switch" role="group" aria-label="Language">${langSwitch()}</div></div>
    <button id="sheetLogout">${icon.logout}${esc(t('nav.signOut'))}</button>
  </div>`;
  // Escape closes the sheet as a click outside does; focus goes back to the More button (#276)
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    closeSheet = null;
    if (!back.isConnected) return false; // already gone (language switch, sign-out): open a new one
    back.remove();
    moreBtn.focus();
    return true;
  };
  back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('a')) close(); });
  back.querySelector('#sheetLogout').addEventListener('click', () => { close(); signOut(); });
  document.addEventListener('keydown', onKey);
  closeSheet = close;
  document.body.append(back);
  // opened by keyboard: focus moves into the sheet, not left on the button behind it (#276)
  if (fromKey) back.querySelector('a, button')?.focus();
}

function toastSignedIn() { toast(t('invite.alreadySignedIn')); }

// Open requests waiting for approval, next to "Requests" for those who can approve them
function showPending(n) {
  document.querySelectorAll('.nav-count').forEach((el) => { el.textContent = n; el.hidden = !n; });
}
window.addEventListener('spokarr:pending', (e) => showPending(e.detail));
function refreshPending() {
  if (!can('manageRequests')) return showPending(0);
  api('/api/requests').then((list) => showPending(list.filter((r) => r.status === 'pending').length)).catch(() => {});
}

// ---------- Router ----------
async function route() {
  if (!session.user) return;
  stopBook();
  stopRequests();
  // a dialog belongs to the page it was opened on (back button, links in toasts);
  // the More sheet goes too, now that the bottom nav stays tappable above it (#290)
  document.querySelectorAll('.modal-back, .sheet-back').forEach((d) => d.remove());
  const here = location.hash;
  const h = here.replace(/^#/, '') || '/';
  window.scrollTo(0, 0);
  // the new page fades in (style.css); the requests page reports its own count
  const v = view();
  v.classList.remove('enter');
  void v.offsetWidth;
  v.classList.add('enter');
  if (h !== '/requests') refreshPending();
  try {
    let m;
    if ((m = h.match(/^\/?(?:\?(.*))?$/))) {
      setActive('discover');
      await pageDiscover(new URLSearchParams(m[1] || '').get('sort') || '');
    }
    else if ((m = h.match(/^\/list(?:\?(.*))?$/))) {
      setActive('');
      const sp = new URLSearchParams(m[1] || '');
      await pageList(sp.get('kind') || '', sp.get('name') || '', sp.get('sort') || '');
    }
    else if ((m = h.match(/^\/row\/([a-z0-9]+)(?:\?(.*))?$/))) {
      setActive('');
      await pageRow(m[1], new URLSearchParams(m[2] || '').get('sort') || '');
    }
    else if ((m = h.match(/^\/search(?:\?(.*))?$/))) {
      setActive('search');
      const sp = new URLSearchParams(m[1] || '');
      await pageSearch(sp.get('q') || '', sp.get('genre') || '', sp.get('sort') || '');
    }
    else if ((m = h.match(/^\/book\/([A-Z0-9]{10})$/))) { setActive(''); await pageBook(m[1]); }
    else if (h.startsWith('/invite/')) { toastSignedIn(); location.hash = '#/'; }
    else if (h === '/requests') { setActive('requests'); await pageRequests(); }
    else if ((m = h.match(/^\/lists(?:\?(.*))?$/))) { setActive('lists'); await pageLists(new URLSearchParams(m[1] || '').get('tab') || 'library'); }
    else if ((m = h.match(/^\/library-series\?(.*)$/))) { setActive('lists'); await pageLibrarySeries(new URLSearchParams(m[1]).get('key') || ''); }
    else if (h === '/users' && isAdmin()) { setActive('users'); await pageUsers(); }
    else if ((m = h.match(/^\/settings(?:\/(\w+))?$/)) && isAdmin()) { setActive('settings'); await pageSettings(m[1]); }
    else location.hash = '#/';
  } catch (e) {
    // the error of a page the user has left does not replace the page they are on now (#277)
    if (location.hash === here) view().innerHTML = empty(icon.warn, errText(e));
  }
}

// Version in the sidebar links to its release notes; a newer release shows a badge
const RELEASES = 'https://github.com/BlugDeg/Spokarr/releases';
function renderUpdate() {
  const st = session.status || {};
  document.querySelectorAll('.version').forEach((el) => { el.textContent = 'v' + st.version; el.href = `${RELEASES}/tag/v${st.version}`; });
  document.querySelectorAll('.update-badge').forEach((el) => {
    const u = st.update;
    el.hidden = !u;
    if (u) { el.href = u.url; el.innerHTML = `${icon.download}<span>${esc(t('update.available', { version: u.version }))}</span>`; }
  });
}

async function start() {
  session.status = await api('/api/status').catch(() => ({ setupRequired: false }));
  session.user = session.status.user || null;
  if (!session.user) {
    // a dialog or the More sheet of the ended session must not cover the login (#274)
    document.querySelectorAll('.modal-back, .sheet-back').forEach((d) => d.remove());
    app.hidden = true;
    authRoot.hidden = false;
    const inv = location.hash.match(/^#\/invite\/([a-f0-9]{48})$/);
    if (inv && !session.status.setupRequired) renderInvite(authRoot, inv[1], start);
    else renderLogin(authRoot, start);
    return;
  }
  session.config = await api('/api/config').catch(() => ({}));
  authRoot.hidden = true;
  authRoot.innerHTML = '';
  app.hidden = false;
  renderUserChip();
  renderUpdate();
  route();
}

document.getElementById('searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  searchInput.blur();
  location.hash = '#/search?q=' + encodeURIComponent(searchInput.value.trim());
});
let typing;
searchInput.addEventListener('input', () => {
  clearTimeout(typing);
  const q = searchInput.value.trim();
  if (q.length < 3) return;
  typing = setTimeout(() => { location.hash = '#/search?q=' + encodeURIComponent(q); }, 600);
});
const moreBtn = document.getElementById('moreBtn');
moreBtn.addEventListener('click', () => moreMenu());
// it is a link with role=button: Enter and Space open it as on a real button (#276)
moreBtn.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  moreMenu(true);
});
window.addEventListener('hashchange', () => {
  // the user went somewhere else: the search they were typing must not pull them back (#277)
  clearTimeout(typing);
  return session.user ? route() : start();
});
window.addEventListener('spokarr:signedout', () => { if (session.user) { session.user = null; start(); } });

applyStaticTexts();
start();
