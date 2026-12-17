// Fork: the series of the Audiobookshelf library, shown like Audiobookshelf's own series view
import { absItems } from './abs.mjs';
import path from 'node:path';
import { LIBRARY_DIR, state } from './store.mjs';
import { safeName, seriesKey } from './util.mjs';
import { gapsOf, has, lastRadioCheck, ownedEpisodes, sabEpisodes } from './radioplay.mjs';
import { lastCatalog } from './publisher.mjs';

/** What the publisher's list adds: episodes out after the highest one owned, and those still to come */
function publisherView(key, owned) {
  const url = state.settings.general.radioSources?.[key] || '';
  const c = url && lastCatalog(key);
  if (!c) return { url, checkedAt: null, newer: [], coming: [] };
  const today = new Date().toISOString().slice(0, 10);
  const max = Math.max(0, ...[...owned].map(Number));
  return {
    url, checkedAt: c.checkedAt, count: c.episodes.length, episodes: c.episodes,
    newer: c.episodes.filter((e) => Number(e.n) > max && !has(owned, e.n) && (!e.date || e.date <= today)),
    coming: c.episodes.filter((e) => e.date && e.date > today && !has(owned, e.n)),
  };
}

// the folder of a library item under the library folder, as parts: ["Murder Tales", "Murder Tales"]
const folderOf = (itemPath) => {
  const rel = path.relative(state.settings.abs.libraryMount || LIBRARY_DIR, itemPath).split(path.sep);
  return rel[0]?.startsWith('..') ? [] : rel.slice(0, -1);
};

/**
 * Radio play (Hörspiel) or audiobook series. Set by hand in the app (`general.seriesKinds`), else guessed
 * like the radio play scripts do: filed as Series/Series/NN, or the author is the series itself.
 */
export function autoKind({ key, dir = [], authors = [] }) {
  if (dir.length >= 2 && seriesKey(dir[0]) === seriesKey(dir[1]) && seriesKey(dir[1]) === key) return 'radio';
  return authors.some((a) => seriesKey(a) === key) ? 'radio' : 'book';
}
export const seriesKindOf = (s) => state.settings.general.seriesKinds?.[s.key]?.kind || autoKind(s);

/** The library's series: key -> { key, name, books, dir (the folder its parts share), authors } */
export async function libraryIndex() {
  const series = new Map();
  for (const i of await absItems()) {
    for (const s of i.series || []) {
      const key = seriesKey(s.name);
      const cur = series.get(key) || { key, name: s.name, books: [], dir: [], authors: [] };
      cur.books.push({ id: i.id, title: i.title, asin: i.asin || '', seq: s.seq, author: i.authors?.[0] || '' });
      const dir = folderOf(i.path);
      if (dir.length >= 2 && !cur.dir.length) cur.dir = dir;
      for (const a of i.authors || []) if (!cur.authors.includes(a)) cur.authors.push(a);
      series.set(key, cur);
    }
  }
  for (const s of series.values()) if (!s.dir.length) s.dir = [s.authors[0] || s.name, s.name];
  return series;
}

/** Fork: the radio play episodes SABnzbd works on now, over all series - for the requests page */
export async function radioDownloads() {
  const out = [];
  for (const s of (await libraryIndex()).values()) {
    if (seriesKindOf(s) !== 'radio') continue;
    const name = s.dir[s.dir.length - 1] || s.name;
    for (const x of await sabEpisodes(name, await ownedEpisodes(s.dir)).catch(() => [])) out.push({ ...x, key: s.key, series: name });
  }
  return out;
}

/** Every series in the library with its books in part order, how it is followed and what it lacks. */
export async function librarySeries(user) {
  const series = await libraryIndex();
  const follows = state.follows.filter((f) => f.userId === user.id && (f.kind === 'series' || f.kind === 'radio'));
  return Promise.all([...series.values()].map(async (s) => {
    s.books.sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity) || a.title.localeCompare(b.title));
    const kind = seriesKindOf(s);
    const base = { key: s.key, name: s.name, books: s.books, kind, autoKind: autoKind(s), dir: s.dir };
    if (kind === 'radio') {
      const f = follows.find((x) => x.kind === 'radio' && x.libraryKey === s.key);
      const check = lastRadioCheck(s.key) || f?.lastCheck || null;
      const missing = (check?.missing || []).filter((m) => m.state !== 'grabbed' || f);
      const owned = await ownedEpisodes(s.dir);
      return { ...base, followName: f ? s.name : '', newCount: missing.length, missing, checkedAt: check?.checkedAt || null, gaps: gapsOf(owned), publisher: publisherView(s.key, owned),
        sab: await sabEpisodes(s.dir[s.dir.length - 1] || s.name, owned).catch(() => []) };
    }
    const f = follows.find((x) => x.kind === 'series' && (x.libraryKey === s.key || seriesKey(x.name) === s.key));
    // the parts not in the library yet, in part order like the series page on Audible
    const seq = (b) => parseFloat(String((b.series || []).find((x) => seriesKey(x.title) === seriesKey(f.name))?.seq ?? '').replace(',', '.'));
    const missing = f ? [...(f.found || [])].sort((a, b) => (Number.isFinite(seq(a)) ? seq(a) : Infinity) - (Number.isFinite(seq(b)) ? seq(b) : Infinity)) : [];
    return { ...base, followName: f?.name || '', newCount: missing.length, missing };
  })).then((list) => list.sort((a, b) => a.name.localeCompare(b.name, 'de')));
}

// "Der Herr der Ringe" / "Herr der Ringe": series names compared without articles
const bare = (name) => seriesKey(String(name).replace(/^(der|die|das|the|a|an|le|la|les|el|il)\s+/i, ''));
// part number as the library writes it in folder names: 1 -> "01", 5.2 -> "05.2"
export const partLabel = (n) => { const [i, d] = String(n).split('.'); return i.padStart(2, '0') + (d ? '.' + d : ''); };

/**
 * Where a book of a series goes in the library so Audiobookshelf files it as the next part: the folder
 * the series' parts already share (Author/Series), the library's series name and its numbering.
 * Audible's name and numbering can differ from the library's ("Die Blutgeschworenen" /
 * "Die Saga der Blutgeschworenen"): the follow made from the library links the two.
 * Null for a book outside any numbered series. `relative` is under the library folder.
 */
export async function librarySlot(book, author) {
  const part = (book.series || []).find((s) => s.seq && Number.isFinite(parseFloat(String(s.seq).replace(',', '.'))));
  if (!part) return null;
  const audibleSeq = parseFloat(String(part.seq).replace(',', '.'));
  const f = state.follows.find((x) => x.kind === 'series' && x.libraryKey && seriesKey(x.name) === seriesKey(part.title));
  const items = await absItems().catch(() => []);
  const owned = items.filter((i) => (i.series || []).some((s) => (f ? seriesKey(s.name) === f.libraryKey : bare(s.name) === bare(part.title))));
  const inLib = owned.flatMap((i) => i.series.filter((s) => (f ? seriesKey(s.name) === f.libraryKey : bare(s.name) === bare(part.title))));
  const name = inLib[0]?.name || part.title;
  const seq = Math.round((audibleSeq + (f?.libraryOffset || 0)) * 100) / 100;
  // the folder the owned parts share: Author/Series/NN - Title -> Author/Series
  const mount = state.settings.abs.libraryMount || LIBRARY_DIR;
  const folders = owned.map((i) => path.relative(mount, i.path).split(path.sep)).filter((p) => p.length >= 3 && !p[0].startsWith('..'));
  const folder = folders.length ? folders[folders.length - 1].slice(0, -1) : [author, safeName(name)];
  return { name, seq, folder, label: partLabel(seq), audibleTitle: part.title };
}
