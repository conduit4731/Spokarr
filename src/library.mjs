// Fork: the series of the Audiobookshelf library, shown like Audiobookshelf's own series view
import { absItems } from './abs.mjs';
import { state } from './store.mjs';
import { seriesKey } from './util.mjs';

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
