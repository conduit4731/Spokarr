// "Set and forget": followed authors and series, and reading lists (Hardcover, Goodreads export).
// Both run as small background jobs on the JSON storage; new books are shown on Discover and, when the
// person wants it, requested automatically through their normal approval.
import { absEnabled, absItems } from './abs.mjs';
import { autoKind, libraryIndex as librarySeriesIndex, seriesKindOf } from './library.mjs';
import { checkRadioSeries, runRadioPlays } from './radioplay.mjs';
import { runCatalogs } from './publisher.mjs';
import { contentLanguage, getBook, listBy, searchAudible } from './audible.mjs';
import { matchScore } from './chaptarr.mjs';
import { notify as sendNotification } from './notify.mjs';
import { autoRequest } from './requests.mjs';
import { save, state } from './store.mjs';
import { cleanTitle, log, norm, randomId, seriesKey, UserError } from './util.mjs';

const HOUR = 3600e3;
const FOLLOW_EVERY = 12 * HOUR;
const LIST_EVERY = 6 * HOUR;
const NO_MATCH_AGAIN = 7 * 24 * HOUR;
const AUTO_RETRY = 6 * HOUR; // a failed automatic request from the reading list is tried again after this
// Automatic requests per person and run – a long list is worked off over several runs
const AUTO_PER_RUN = 5;
const AUTO_TRIES = 3; // a followed book whose automatic request keeps failing is announced instead after this many checks
const KINDS = ['author', 'series', 'narrator']; // fork: narrators too
const LIBRARY_EVERY = 24 * HOUR;
const LIBRARY_PER_RUN = 20; // new library follows per run: each one asks Audible for the list

// What is kept of a book for the personal rows (the full entry comes from Audible on the book page)
const slim = (b) => ({
  asin: b.asin, title: b.title, subtitle: b.subtitle || '', authors: b.authors || [], narrators: b.narrators || [],
  series: b.series || [], cover: b.cover || '', coverSmall: b.coverSmall || '', release: b.release || '',
  language: b.language || '', minutes: b.minutes || 0, abridged: !!b.abridged,
});
// What the follow's ASINs belong to (#139)
const scope = () => `${state.settings.general.region}|${contentLanguage()}`;
const userOf = (id) => state.users.find((u) => u.id === id);
// "New book" goes to the shared notification target: once per book, not again for every follow that
// finds it (the same person's series follow, someone else's author follow), and not when the book is
// already requested, e.g. by an automatic request a moment earlier (#137)
function notify(event, data, params) {
  if (event === 'new_book' && (state.requests.some((r) => r.asin === data.asin)
    || state.follows.filter((x) => x.found?.some((y) => y.asin === data.asin)).length > 1)) return;
  return sendNotification(event, data, params);
}

// ---------- Following authors and series ----------

// newest first for both: what matters is what came out since the last check (#36)
const books = (kind, name) => listBy(kind, name, kind === 'series' ? { limit: 100, newest: true } : { limit: 100, sort: 'new' });

export function followsOf(user) {
  // "{n} new" counts what the Discover row "New from authors & series you follow" shows (60 days);
  // the found list itself keeps up to 50 books for good
  const since = Date.now() - 60 * 24 * HOUR;
  return state.follows.filter((f) => f.userId === user.id)
    .map(({ seen, ...f }) => ({ ...f, newCount: (f.found || []).filter((b) => Date.parse(b.at) > since).length }));
}

// Fork: the part number a book has in the series `name`, or null
const partOf = (b, name) => {
  const s = (b.series || []).find((x) => seriesKey(x.title) === seriesKey(name));
  const n = s ? parseFloat(String(s.seq ?? s.sequence ?? '').replace(',', '.')) : NaN;
  return Number.isFinite(n) ? n : null;
};

/**
 * Follow an author or series. The books there today count as known, only later ones are "new".
 * Fork: `after` (series only, set when following from the library): parts numbered above it count as
 * new even when they are out already - the continuations of what you own.
 */
export async function follow(user, { kind, name, auto = false, after = null, fromLibrary = false } = {}) {
  name = String(name || '').trim().slice(0, 200);
  if (!KINDS.includes(kind) || !name) throw new UserError('follow_invalid');
  const same = kind === 'series' ? seriesKey : norm;
  let f = state.follows.find((x) => x.userId === user.id && x.kind === kind && same(x.name) === same(name));
  if (f) {
    f.auto = !!auto;
  } else {
    const now = await books(kind, name);
    const continuing = kind === 'series' && Number.isFinite(after);
    const known = continuing ? now.filter((b) => !(partOf(b, name) > after)) : now;
    f = { id: randomId(4), userId: user.id, kind, name, auto: !!auto, createdAt: new Date().toISOString(), checkedAt: new Date().toISOString(), seen: known.map((b) => b.asin), found: [] };
    if (continuing) { f.after = after; f.checkedAt = new Date(0).toISOString(); } // checked on the next run, so the continuations show up then
    if (fromLibrary) f.fromLibrary = true;
    state.follows.push(f);
    f.scope = scope();
  }
  await save.follows();
  const { seen, ...out } = f;
  return out;
}

export async function unfollow(user, id) {
  const i = state.follows.findIndex((f) => f.id === id && f.userId === user.id);
  if (i < 0) throw new UserError('not_found', {}, 404);
  const [gone] = state.follows.splice(i, 1);
  await save.follows();
  // fork: followed from the library and dropped by hand - the library sync leaves it alone from now on
  const u = userOf(user.id);
  if (gone.fromLibrary && u) {
    u.libraryUnfollowed = [...(u.libraryUnfollowed || []), { kind: gone.kind, name: gone.name, ...(gone.libraryKey ? { key: gone.libraryKey } : {}) }].slice(-1000);
    await save.users();
  }
}

async function checkFollow(f) {
  // ASINs differ per Audible marketplace and language edition. After the region or the content language
  // was changed, the books listed now are taken as known instead of all coming back as "new" (#139)
  if (f.scope && f.scope !== scope()) {
    f.seen = [...new Set([...(f.seen || []), ...(await books(f.kind, f.name)).map((b) => b.asin).filter(Boolean)])];
    f.scope = scope();
    f.checkedAt = new Date().toISOString();
    return;
  }
  f.scope = scope();
  const user = userOf(f.userId);
  // disabled: left unchecked, so the books are still "new" if the person is enabled again
  if (!user || user.disabled) return;
  const seen = new Set(f.seen || []);
  // Parts of a series that came out before the person followed it were "there today", even when an
  // older version did not list them (it saw only the best-selling parts): known, not new (#36)
  const before = f.kind === 'series' ? String(f.createdAt || '').slice(0, 10) : '';
  const fresh = [];
  for (const b of await books(f.kind, f.name)) {
    if (!b.asin || seen.has(b.asin)) continue;
    // fork: a numbered part above what you owned when following counts as new, however old it is
    if (Number.isFinite(f.after) && partOf(b, f.name) !== null) {
      if (partOf(b, f.name) > f.after) fresh.push(b); else seen.add(b.asin);
      continue;
    }
    if (before && b.release && b.release.slice(0, 10) < before) seen.add(b.asin);
    else fresh.push(b);
  }
  f.checkedAt = new Date().toISOString();
  // With automatic requests, a book beyond the AUTO_PER_RUN slots of this run, or one whose request
  // failed, stays unseen and comes up again on the next check; it used to be marked seen and only
  // announced, so it was never requested (#45). A request that fails AUTO_TRIES times is given up.
  let auto = 0;
  const tries = f.tries || {};
  for (const b of fresh) {
    if (!(f.found || []).some((x) => x.asin === b.asin)) {
      f.found = [{ ...slim(b), at: f.checkedAt }, ...(f.found || [])].slice(0, 50);
      log(`New book from ${f.name}:`, b.title, `(followed by ${user.username})`);
    }
    if (f.auto && auto >= AUTO_PER_RUN) continue; // next check
    if (f.auto) {
      auto++;
      try {
        const req = await autoRequest(user, b.asin, 'follow');
        delete tries[b.asin];
        if (req) { seen.add(b.asin); continue; }
        // not requested (already in the library or requested, no permission): announced as before
      } catch (e) {
        log('Automatic request failed:', b.title, e.message);
        tries[b.asin] = (tries[b.asin] || 0) + 1;
        if (tries[b.asin] < AUTO_TRIES) continue; // next check
        delete tries[b.asin];
      }
    }
    seen.add(b.asin);
    notify('new_book', { book: b, asin: b.asin, requestedBy: user.id }, { name: f.name });
  }
  if (Object.keys(tries).length) f.tries = tries;
  else delete f.tries;
  f.seen = [...seen];
}

// ---------- Reading lists ----------

export function listOf(user) {
  return state.lists.filter((x) => x.userId === user.id);
}

/** Lists settings of a person, without the Hardcover token */
export function listSettings(user) {
  const l = user.lists || {};
  return {
    auto: !!l.auto,
    hardcover: { connected: !!l.hardcover?.token, syncedAt: l.hardcover?.syncedAt || null, error: l.hardcover?.error || null, errorParams: (l.hardcover?.error && l.hardcover?.errorParams) || null, count: listOf(user).filter((x) => x.source === 'hardcover').length },
    goodreads: { importedAt: l.goodreads?.importedAt || null, count: listOf(user).filter((x) => x.source === 'goodreads').length },
    storygraph: { importedAt: l.storygraph?.importedAt || null, count: listOf(user).filter((x) => x.source === 'storygraph').length },
  };
}

/** Adds books to a person's list (new ones only); returns how many were new */
function addToList(user, source, rows) {
  let added = 0;
  const now = new Date().toISOString();
  const keep = new Set();
  // books the person removed from their list here stay removed while they are on the shelf
  const removed = new Set(user.lists?.removed?.[source] || []);
  for (const r of rows) {
    const title = String(r.title || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const author = String(r.author || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!title || !author) continue;
    const extId = String(r.id || `${norm(title)}|${norm(author)}`).slice(0, 80);
    keep.add(extId);
    if (removed.has(extId)) continue;
    if (state.lists.some((x) => x.userId === user.id && x.source === source && x.extId === extId)) continue;
    state.lists.push({ id: randomId(4), userId: user.id, source, extId, title, author, isbn: String(r.isbn || '').replace(/[^0-9X]/gi, '').slice(0, 13), asin: null, book: null, checkedAt: null, addedAt: now });
    added++;
  }
  // a book taken off the shelf is forgotten, so adding it there again later brings it back
  if (removed.size && keep.size) user.lists.removed[source] = [...removed].filter((x) => keep.has(x));
  return { added, keep };
}

/**
 * Goodreads export (My Books → Import and export → Export library). The browser reads the CSV and
 * sends the "to-read" rows only. Goodreads no longer serves shelf RSS feeds, so this is a one-off import.
 */
export async function importGoodreads(user, rows, source = 'goodreads') { // fork: 'storygraph' too, same rows
  if (!Array.isArray(rows)) throw new UserError('list_invalid');
  if (rows.length > 3000) throw new UserError('too_large', {}, 413);
  const { added, keep } = addToList(user, source, rows);
  // an export is the whole "to-read" shelf: books no longer on it leave the list, as with Hardcover. An
  // export without a single usable row is not taken as "the shelf is empty" (wrong file, failed parse).
  if (keep.size) state.lists = state.lists.filter((x) => !(x.userId === user.id && x.source === source && !keep.has(x.extId)));
  user.lists = { ...user.lists, [source]: { importedAt: new Date().toISOString() } };
  await Promise.all([save.lists(), save.users()]);
  resolveSoon();
  return { added, total: listOf(user).filter((x) => x.source === source).length };
}

const HARDCOVER = 'https://api.hardcover.app/v1/graphql';
const WANT_TO_READ = `query WantToRead($offset: Int!) {
  me { user_books(where: {status_id: {_eq: 1}}, limit: 100, offset: $offset, order_by: {id: desc}) {
    book { id title contributions { author { name } } }
  } }
}`;

// "Want to Read" is read in pages of 100, up to HARDCOVER_MAX books. `complete` says whether the end
// of the list was reached: only then can a book missing from it have been taken off (#51).
const HARDCOVER_MAX = 10000;
async function hardcoverBooks(token) {
  const out = [];
  out.complete = false;
  for (let offset = 0; offset < HARDCOVER_MAX; offset += 100) {
    let r;
    try {
      r = await fetch(HARDCOVER, {
        method: 'POST', signal: AbortSignal.timeout(20000),
        headers: { 'Content-Type': 'application/json', authorization: `Bearer ${token}`, 'user-agent': 'Spokarr' },
        body: JSON.stringify({ query: WANT_TO_READ, variables: { offset } }),
      });
    } catch (e) { throw new UserError('hardcover_unreachable', { error: e.message }, 502); }
    if (r.status === 401 || r.status === 403) throw new UserError('hardcover_token', {}, 400);
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || d.errors) {
      const m = d?.errors?.[0]?.message || `HTTP ${r.status}`;
      throw new UserError(/jwt|token|auth/i.test(m) ? 'hardcover_token' : 'hardcover_error', { error: m }, 400);
    }
    const me = Array.isArray(d.data?.me) ? d.data.me[0] : d.data?.me;
    const page = me?.user_books || [];
    for (const ub of page) {
      const b = ub.book;
      if (!b?.id || !b.title) continue;
      out.push({ id: `hc:${b.id}`, title: b.title, author: b.contributions?.[0]?.author?.name || '' });
    }
    if (page.length < 100) { out.complete = true; break; }
  }
  if (!out.complete) log(`Hardcover: "Want to Read" has more than ${HARDCOVER_MAX} books, only the newest ${HARDCOVER_MAX} were read`);
  return out;
}

/** Connect (or change) Hardcover with the person's API token and sync right away */
export async function setLists(user, { hardcoverToken, auto } = {}) {
  const l = { ...user.lists };
  if (auto !== undefined) l.auto = !!auto;
  if (hardcoverToken !== undefined) {
    const token = String(hardcoverToken || '').trim().replace(/^bearer\s+/i, '');
    if (!token) {
      l.hardcover = null;
      state.lists = state.lists.filter((x) => !(x.userId === user.id && x.source === 'hardcover'));
      await save.lists();
    } else {
      await hardcoverBooks(token); // check the token before it is stored
      l.hardcover = { token, syncedAt: null, error: null };
    }
  }
  user.lists = l;
  await save.users();
  if (l.hardcover?.token && hardcoverToken) await syncHardcover(user);
  return listSettings(user);
}

export async function syncHardcover(user) {
  const hc = user.lists?.hardcover;
  if (!hc?.token) throw new UserError('hardcover_token', {}, 400);
  try {
    const rows = await hardcoverBooks(hc.token);
    const { added, keep } = addToList(user, 'hardcover', rows);
    // books taken off "Want to Read" leave the list – known only when the whole list was read
    if (rows.complete) state.lists = state.lists.filter((x) => !(x.userId === user.id && x.source === 'hardcover' && !keep.has(x.extId)));
    Object.assign(hc, { syncedAt: new Date().toISOString(), error: null });
    if (added) log(`Hardcover: ${added} new book(s) on the list of ${user.username}`);
  } catch (e) {
    // the reason goes with the code: "Hardcover is not reachable ({error})" was shown with it left empty
    Object.assign(hc, { syncedAt: new Date().toISOString(), error: e.code || e.message, errorParams: e.params || null });
    throw e;
  } finally {
    await Promise.all([save.lists(), save.users()]);
  }
  resolveSoon();
  return listSettings(user);
}

export async function removeFromList(user, id) {
  const i = state.lists.findIndex((x) => x.id === id && x.userId === user.id);
  if (i < 0) throw new UserError('not_found', {}, 404);
  const [x] = state.lists.splice(i, 1);
  // Remembered: the next Hardcover sync or Goodreads import would add it again, and with "request
  // automatically" request it once it shows up on Audible
  if (x.extId) {
    const r = user.lists?.removed || {};
    user.lists = { ...user.lists, removed: { ...r, [x.source]: [...new Set([...(r[x.source] || []), x.extId])] } };
  }
  await Promise.all([save.lists(), save.users()]);
}

/**
 * Finds the audiobook for a list entry: title and author on Audible, the content language first.
 * A subtitle or a series note ("(Stormlight Archive, #1)") in the list title is left out for the search.
 */
export async function findAudiobook(title, author) {
  const full = cleanTitle(title);
  const short = full.split(/:\s|\s[–—-]\s/)[0].trim();
  // searched and compared without the subtitle, but the volume comes from the whole list title
  const target = { title: short, rawTitle: title, authors: [author] };
  const pick = (items) => items
    .map((b) => ({ b, s: matchScore(target, { title: b.title, subtitle: b.subtitle, author: { authorName: (b.authors || []).join(' ') } }) }))
    .filter((x) => x.s > 0).sort((a, b) => b.s - a.s)[0]?.b || null;
  // searched without a name suffix too: Audible lists "Kurt Vonnegut", not "Kurt Vonnegut Jr." (#114)
  for (const languageOnly of [true, false]) {
    const items = await searchAudible({ title: short, author: author && author.replace(/,?\s+(jr|sr|ii|iii|iv|ph\.?d)\.?$/i, ''), num_results: 25, products_sort_by: 'Relevance' }, { languageOnly });
    const hit = pick(items);
    if (hit) return hit;
  }
  return null;
}

let resolving = false;
let resolveTimer = null;
function resolveSoon() {
  clearTimeout(resolveTimer);
  resolveTimer = setTimeout(() => resolveLists().catch((e) => log('Reading list matching failed:', e.message)), 1000);
}

// ---------- Fork: waiting for the translation ----------

const WAITING_AGAIN = 24 * HOUR;
const otherLanguage = (b) => !!(b.language && contentLanguage() && b.language.toLowerCase() !== contentLanguage().toLowerCase());

/**
 * The content-language edition of a book only out in another language yet. Titles differ between
 * languages ("Morning Star" / "Tag der Entscheidung"), so it is the same author's book with the same
 * part number in a series - in the same series by name, or else the only such part among the author's books.
 * shortcut: a book outside any series is matched by its title only, so a translated title is not found;
 * mark such a book by hand once its translation is out.
 */
export async function findTranslation(original) {
  const author = original.authors?.[0];
  const part = (original.series || []).find((s) => s.seq);
  if (!author) return null;
  if (!part) return (await findAudiobook(original.title, author).catch(() => null)) || null;
  const seq = parseFloat(String(part.seq).replace(',', '.'));
  const mine = (await listBy('author', author, { limit: 50, sort: 'new' })).filter((b) => !otherLanguage(b));
  const same = (b, byName) => (b.series || []).some((s) => parseFloat(String(s.seq).replace(',', '.')) === seq && (!byName || seriesKey(s.title) === seriesKey(part.title)));
  const named = mine.filter((b) => same(b, true));
  if (named.length) return named[0];
  const any = mine.filter((b) => same(b, false));
  return any.length === 1 ? any[0] : null;
}

/** Marks a book of another language: its translation is looked for daily and joins the reading list. */
export async function waitForTranslation(user, book) {
  if (!book?.asin) throw new UserError('list_invalid');
  if (state.lists.some((x) => x.userId === user.id && (x.waiting?.asin === book.asin || x.asin === book.asin))) return { ok: true };
  state.lists.push({ id: randomId(4), userId: user.id, source: 'manual', extId: 'wait:' + book.asin, title: book.title, author: book.authors?.[0] || '', isbn: '', asin: null, book: null, waiting: slim(book), checkedAt: null, addedAt: new Date().toISOString() });
  await save.lists();
  resolveSoon();
  return { ok: true };
}

/** Matches open list entries to Audible and requests them for people who want that */
export async function resolveLists(max = 40) {
  if (resolving) return;
  resolving = true;
  const autoDone = new Map();
  try {
    const now = Date.now();
    const open = state.lists.filter((x) => !x.asin && (!x.checkedAt || now - Date.parse(x.checkedAt) > (x.waiting ? WAITING_AGAIN : NO_MATCH_AGAIN))).slice(0, max);
    for (const x of open) {
      try {
        const b = x.waiting ? await findTranslation(x.waiting) : await findAudiobook(x.title, x.author);
        x.checkedAt = new Date().toISOString();
        // fork: only another language's edition is out (the English one, the German not yet): remember it
        // and look for the translation daily instead of taking the wrong language
        if (b && !x.waiting && otherLanguage(b)) { x.waiting = slim(b); continue; }
        if (b) { x.asin = b.asin; x.book = slim(b); if (x.waiting) { x.translatedAt = x.checkedAt; delete x.waiting; } }
      } catch (e) { log('Audible lookup failed:', x.title, e.message); break; }
    }
    // automatic requests for matched books nobody has asked for yet
    // An entry counts as handled once autoRequest has answered (a request, or null: already requested, in
    // the library, no permission). If it failed (Audible or the indexer unreachable), the entry stays open
    // and is tried again after AUTO_RETRY; it used to be marked requested before the attempt (#43) and so was
    // never requested at all.
    for (const x of state.lists.filter((y) => y.asin && !y.requested && !(y.autoFailedAt && now - Date.parse(y.autoFailedAt) < AUTO_RETRY))) {
      const user = userOf(x.userId);
      if (!user?.lists?.auto || user.disabled) continue; // not marked requested, so it happens once enabled again
      const n = autoDone.get(user.id) || 0;
      if (n >= AUTO_PER_RUN) continue;
      try {
        const req = await autoRequest(user, x.asin, 'list');
        x.requested = true;
        delete x.autoFailedAt;
        if (req) autoDone.set(user.id, n + 1);
      } catch (e) {
        log('Automatic request failed:', x.title, e.message);
        x.autoFailedAt = new Date().toISOString();
        autoDone.set(user.id, n + 1); // a failure uses up a slot too, so an outage costs at most AUTO_PER_RUN tries
      }
    }
    await save.lists();
  } finally {
    resolving = false;
  }
}

// ---------- Personal rows on Discover ----------

export function personalRows(user) {
  const since = Date.now() - 60 * 24 * HOUR;
  const fresh = state.follows.filter((f) => f.userId === user.id)
    .flatMap((f) => (f.found || []).filter((b) => Date.parse(b.at) > since))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const unique = (arr) => [...new Map(arr.map((b) => [b.asin, b])).values()];
  const list = listOf(user).filter((x) => x.book).sort((a, b) => Date.parse(b.addedAt) - Date.parse(a.addedAt)).map((x) => x.book);
  return [
    { id: 'follows', items: unique(fresh).slice(0, 40) },
    { id: 'readinglist', items: unique(list).slice(0, 40) },
  ];
}

// ---------- Fork: following the Audiobookshelf library ----------

// "Der Herr der Ringe" / "Herr der Ringe", "The First Law" / "First Law": compared without articles
const bare = (name) => seriesKey(String(name).replace(/^(der|die|das|the|a|an|le|la|les|el|il)\s+/i, ''));
/**
 * Audible's name for a library series without an ASIN: the series of the author's books found by the
 * name that is the same without articles, or contains / is contained in it. Null when none fits.
 */
export async function seriesByName(name, author) {
  const found = await searchAudible({ keywords: name, ...(author ? { author } : {}), num_results: 50, products_sort_by: 'Relevance' }, { languageOnly: true }).catch(() => []);
  const titles = [...new Set(found.flatMap((b) => (b.series || []).map((s) => s.title)))];
  const want = bare(name);
  return titles.find((x) => bare(x) === want) || titles.find((x) => bare(x).includes(want) || want.includes(bare(x))) || null;
}

let librarySyncedAt = 0;
/**
 * Follows every series of the library (and its authors when switched on) for the owner, so new books and
 * continuations turn up without pressing "Follow" for each. Skipped: the exclusion list, and series whose
 * author is the series itself (radio plays filed as Series/Series/NN, which another pipeline fetches).
 * At most LIBRARY_PER_RUN new follows a run; the rest follow on the next runs. Unfollowing one by hand
 * is remembered, so it is not followed again.
 */
/** The library's series: key -> { name, max owned part, ASIN of the highest owned part, author, radio play } */
function libraryIndex(items, withAuthors = false) {
  const series = new Map();
  const authors = new Map();
  for (const i of items) {
    for (const s of i.series || []) {
      const key = seriesKey(s.name);
      const cur = series.get(key) || { name: s.name, max: null, asin: '', asinSeq: null, author: i.authors?.[0] || '', radio: false };
      if ((i.authors || []).some((a) => seriesKey(a) === key)) cur.radio = true;
      if (s.seq !== null && !(cur.max >= s.seq)) cur.max = s.seq;
      if (i.asin && !(cur.asinSeq >= (s.seq ?? -1))) { cur.asin = i.asin; cur.asinSeq = s.seq ?? -1; }
      series.set(key, cur);
    }
    if (withAuthors) for (const a of i.authors || []) if (!authors.has(norm(a))) authors.set(norm(a), a);
  }
  return { series, authors };
}

// Audible's name and numbering for a library series, read from the highest owned part with an ASIN:
// Audiobookshelf's "Dune" is Audible's "Der Wüstenplanet", and a search by the library's name finds nothing.
async function audibleSeries(s) {
  // linked by hand (Audible's series page): that name, whatever the library calls the series
  const linked = state.settings.general.seriesLinks?.[s.key];
  if (linked) return { name: linked, after: null };
  const b = s.asin ? await getBook(s.asin).catch(() => null) : null;
  const list = b?.series || [];
  const hit = list.find((x) => seriesKey(x.title) === seriesKey(s.name)) || list.find((x) => Number(x.seq) === s.asinSeq) || list[0];
  if (!hit) return { name: (await seriesByName(s.name, s.author)) || s.name, after: s.max };
  const seq = parseFloat(String(hit.seq).replace(',', '.'));
  return { name: hit.title, after: Number.isFinite(seq) ? seq : s.max };
}

const offsetOf = (s, target) => (s.max !== null && Number.isFinite(target.after) ? Math.round((s.max - target.after) * 100) / 100 : 0);
const libraryFollowOf = (user, key) => state.follows.find((f) => f.userId === user.id && f.kind === 'series' && (f.libraryKey === key || seriesKey(f.name) === key));

/**
 * Fork: links a library series to an Audible series by hand ('' = undo), when the names differ too much
 * ("Thrawn - Der Aufstieg" is "Thrawn Ascendancy" on Audible). Follows of the series look again under
 * that name; every part the library lacks counts as missing.
 */
export async function linkSeries(key, audible) {
  const g = state.settings.general;
  audible = String(audible || '').trim().slice(0, 200);
  g.seriesLinks = { ...(g.seriesLinks || {}) };
  if (audible) g.seriesLinks[key] = audible; else delete g.seriesLinks[key];
  if (audible) {
    for (const f of state.follows) {
      if (f.kind !== 'series' || !(f.libraryKey === key || seriesKey(f.name) === key)) continue;
      Object.assign(f, { name: audible, libraryKey: key, seen: [], found: [], after: 0, libraryOffset: 0, checkedAt: new Date(0).toISOString() });
    }
  }
  await Promise.all([save.settings(), save.follows()]);
  return { key, audible };
}

/**
 * Fork: radio play or audiobook, set by hand for one library series ('' = guess again). Follows of the
 * other kind for it end: a radio play is not looked for on Audible, an audiobook not by episode number.
 */
export async function setSeriesKind(key, kind, name = '') {
  const g = state.settings.general;
  const kinds = { ...(g.seriesKinds || {}) };
  if (kind === 'radio' || kind === 'book') kinds[key] = { kind, name: String(name).slice(0, 200) }; else delete kinds[key];
  g.seriesKinds = kinds;
  const lib = (await librarySeriesIndex()).get(key);
  const now = kinds[key]?.kind || (lib ? autoKind(lib) : 'book');
  state.follows = state.follows.filter((f) => !((now === 'radio' && f.kind === 'series' && (f.libraryKey === key || seriesKey(f.name) === key)) || (now !== 'radio' && f.kind === 'radio' && f.libraryKey === key)));
  await Promise.all([save.settings(), save.follows()]);
  return { kinds };
}

/** Fork: the tick on a series in Lists → Library - follow it under Audible's name, or stop following it. */
export async function followLibrarySeries(user, key, on) {
  const lib = (await librarySeriesIndex()).get(key);
  if (lib && seriesKindOf(lib) === 'radio') {
    if (user.role !== 'admin') throw new UserError('forbidden', {}, 403); // it downloads without a request
    const i = state.follows.findIndex((f) => f.userId === user.id && f.kind === 'radio' && f.libraryKey === key);
    if (!on && i >= 0) state.follows.splice(i, 1);
    if (on && i < 0) {
      // radio follows download for everyone: a second admin's tick starts no second search
      const other = state.follows.find((f) => f.kind === 'radio' && f.libraryKey === key);
      state.follows.push({ id: randomId(4), userId: user.id, kind: 'radio', name: lib.name, libraryKey: key, createdAt: new Date().toISOString(), lastCheck: other?.lastCheck });
      // the first search right away: grabs what is missing
      if (!other) checkRadioSeries(lib, { grab: true }).then((r) => { for (const f of state.follows) if (f.kind === 'radio' && f.libraryKey === key) f.lastCheck = r; save.follows(); })
        .catch((e) => log(`Radio play ${lib.name}:`, e.message));
    }
    await save.follows();
    return { following: on, name: lib.name };
  }
  const existing = libraryFollowOf(user, key);
  if (!on) {
    if (existing) await unfollow(user, existing.id);
    return { following: false };
  }
  user.libraryUnfollowed = (user.libraryUnfollowed || []).filter((x) => x.key !== key && seriesKey(x.name) !== key);
  if (existing) return { following: true, name: existing.name };
  const s = libraryIndex(await absItems({ strict: true })).series.get(key);
  if (!s) throw new UserError('not_found', {}, 404);
  const target = await audibleSeries(s);
  const f = await follow(user, { kind: 'series', name: target.name, after: target.after, auto: !!state.settings.general.libraryFollowAuto, fromLibrary: true });
  const stored = state.follows.find((y) => y.id === f.id);
  if (stored) { stored.libraryKey = key; stored.fromLibrary = true; stored.libraryOffset = offsetOf(s, target); }
  await Promise.all([save.follows(), save.users()]);
  return { following: true, name: target.name };
}

export async function syncLibraryFollows({ force = false } = {}) {
  const g = state.settings.general;
  if (!g.libraryFollow || !absEnabled()) return 0;
  if (!force && Date.now() - librarySyncedAt < LIBRARY_EVERY) return 0;
  const owner = state.users.find((u) => u.owner && !u.disabled) || state.users.find((u) => u.role === 'admin' && !u.disabled);
  if (!owner) return 0;
  const { series, authors } = libraryIndex(await absItems({ strict: true }), g.libraryFollowAuthors);
  // fork: a radio play (auto or set in the app) is followed by episode number, not on Audible
  for (const s of (await librarySeriesIndex()).values()) if (series.has(s.key)) series.get(s.key).radio = seriesKindOf(s) === 'radio';
  // a series switched to radio play loses its Audible follow
  const before = state.follows.length;
  state.follows = state.follows.filter((f) => !(f.kind === 'series' && series.get(f.libraryKey || seriesKey(f.name))?.radio));
  if (state.follows.length !== before) await save.follows();
  const excluded = new Set((g.libraryFollowExclude || []).map(seriesKey));
  // dropped by hand: by the library's key and by the name it was followed under
  const dropped = new Set((owner.libraryUnfollowed || []).flatMap((x) => [x.kind + ':' + seriesKey(x.name), ...(x.key ? ['series:' + x.key] : [])]));
  const followed = (kind, name) => state.follows.some((f) => f.userId === owner.id && f.kind === kind && (kind === 'series' ? seriesKey(f.name) === seriesKey(name) : norm(f.name) === norm(name)));
  const todo = [
    ...[...series].filter(([key, s]) => !excluded.has(key) && !s.radio && !dropped.has('series:' + key))
      .map(([key, s]) => ({ kind: 'series', name: s.name, after: s.max, lib: s, libKey: key })),
    ...[...authors.values()].filter((a) => !excluded.has(seriesKey(a)) && !series.get(seriesKey(a))?.radio && !dropped.has('author:' + seriesKey(a)))
      .map((a) => ({ kind: 'author', name: a, after: null })),
  ].filter((x) => !followed(x.kind, x.name) && !(x.libKey && libraryFollowOf(owner, x.libKey)));
  let added = 0;
  for (const x of todo.slice(0, LIBRARY_PER_RUN)) {
    try {
      const target = x.lib ? await audibleSeries(x.lib) : x;
      if (followed(x.kind, target.name)) continue;
      const f = await follow(owner, { kind: x.kind, name: target.name, after: target.after, auto: !!g.libraryFollowAuto, fromLibrary: true });
      // the library's part number minus Audible's for the same book: imports are numbered like the library
      if (x.libKey) { const stored = state.follows.find((y) => y.id === f.id); if (stored) { stored.libraryKey = x.libKey; stored.libraryOffset = offsetOf(x.lib, target); } }
      added++;
    } catch (e) { log(`Following ${x.name} from the library failed:`, e.message); }
  }
  if (added) await save.follows();
  // all done: wait a day; more to do: the next run (10 min) carries on
  if (todo.length <= LIBRARY_PER_RUN) librarySyncedAt = Date.now();
  if (added) log(`Library: now following ${added} more (${Math.max(0, todo.length - added)} to go)`);
  return added;
}

// ---------- Background job ----------

let running = false;
export async function runWatchJobs() {
  if (running) return;
  running = true;
  try {
    const now = Date.now();
    for (const f of state.follows) {
      if (f.kind === 'radio') continue; // fork: radio plays, see runRadioPlays
      if (f.checkedAt && now - Date.parse(f.checkedAt) < FOLLOW_EVERY) continue;
      try { await checkFollow(f); } catch (e) { log(`Checking ${f.name} failed:`, e.message); f.checkedAt = new Date().toISOString(); }
    }
    await save.follows();
    await syncLibraryFollows().catch((e) => log('Following the library failed:', e.message));
    await runCatalogs(async (key) => (await librarySeriesIndex()).get(key)).catch((e) => log('Publisher lists failed:', e.message));
    await runRadioPlays(async (key) => (await librarySeriesIndex()).get(key)).then(() => save.follows()).catch((e) => log('Radio plays failed:', e.message));
    for (const u of state.users) {
      const hc = u.lists?.hardcover;
      if (u.disabled || !hc?.token || (hc.syncedAt && now - Date.parse(hc.syncedAt) < LIST_EVERY)) continue;
      await syncHardcover(u).catch((e) => log(`Hardcover sync for ${u.username} failed:`, e.message));
    }
    await resolveLists();
  } finally {
    running = false;
  }
}
