// Fork: the series of the Audiobookshelf library, shown like Audiobookshelf's own series view
import { absItems } from './abs.mjs';
import path from 'node:path';
import { LIBRARY_DIR, state } from './store.mjs';
import { safeName, seriesKey } from './util.mjs';

/** Every series in the library with its books in part order, and the name it is followed under. */
export async function librarySeries(user) {
  const series = new Map();
  for (const i of await absItems()) {
    for (const s of i.series || []) {
      const key = seriesKey(s.name);
      const cur = series.get(key) || { key, name: s.name, books: [] };
      cur.books.push({ id: i.id, title: i.title, asin: i.asin || '', seq: s.seq, author: i.authors?.[0] || '' });
      series.set(key, cur);
    }
  }
  const follows = state.follows.filter((f) => f.userId === user.id && f.kind === 'series');
  return [...series.values()].map((s) => {
    s.books.sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity) || a.title.localeCompare(b.title));
    const f = follows.find((x) => x.libraryKey === s.key || seriesKey(x.name) === s.key);
    // the parts not in the library yet, in part order like the series page on Audible
    const seq = (b) => parseFloat(String((b.series || []).find((x) => seriesKey(x.title) === seriesKey(f.name))?.seq ?? '').replace(',', '.'));
    const missing = f ? [...(f.found || [])].sort((a, b) => (Number.isFinite(seq(a)) ? seq(a) : Infinity) - (Number.isFinite(seq(b)) ? seq(b) : Infinity)) : [];
    return { ...s, followName: f?.name || '', newCount: missing.length, missing };
  }).sort((a, b) => a.name.localeCompare(b.name, 'de'));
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
