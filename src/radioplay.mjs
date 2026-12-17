// Fork: radio plays (Hörspiele). Audible does not list them, so they are followed by episode number:
// Prowlarr is searched for "Series Folge NN", what the library lacks goes to SABnzbd's `audiobooks`
// category, whose script (hoerspiel-import.sh) files it as Series/Series/NN - Title. The rules are the
// ones of the gap finder hoerspiel-luecken.sh this replaces.
import fs from 'node:fs/promises';
import path from 'node:path';
import { sab } from './sab.mjs';
import { DATA_DIR, LIBRARY_DIR, state } from './store.mjs';
import { cached, fetchJson, log, trimUrl } from './util.mjs';
import { lastCatalog } from './publisher.mjs';

export const RADIO_CATEGORY = 'audiobooks';
const TRIED = path.join(DATA_DIR, 'versucht.txt'); // "Series|Nr|Release", the gap finder's file
const PER_RUN = 15; // downloads a run starts at most, over all series

// "Tony.Ballard_56" -> "tony ballard 56"
const key = (s) => String(s || '').toLowerCase().replace(/[._]/g, ' ').replace(/ +/g, ' ').trim();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Episode number and title of a release of the series, or null for a pack, another series or a raw post.
 * Accepts "Serie - Folge 12 Titel", "Serie 12 - Titel", "Serie-F84", "Serie [Teil 6]", a word or an
 * author before the series ("Andreas Masuth - Planet Eden - Teil 3").
 */
export function parseEpisode(series, title) {
  let t = String(title).replace(/&#?39;/g, "'").replace(/(\d)\.(\d)/g, '$1#$2').replace(/[._]+/g, ' ').replace(/#/g, '.').replace(/ +/g, ' ');
  if (t.startsWith('(')) return null; // raw usenet post "(01/12) ...par2"
  if (/Sammel|\d ?(-|bis) ?\d+(\.\d)? ?\(|(Folge|Teil) ?[\d.]+ ?(-|bis) ?\d|F\d+ ?- ?F\d+|\d+ Folgen/i.test(t)) return null;
  const n = series.length;
  if (key(t.slice(0, n)) !== key(series)) {
    const at = t.toLowerCase().indexOf(series.toLowerCase());
    if (at < 0) return null;
    const pre = t.slice(0, at);
    if (!(pre.length <= 60 && /( - |: |^[^ ]+ )$/.test(pre))) return null;
    t = t.slice(at);
  }
  let r = t.slice(n);
  r = r.replace(/^([ :-]*)F(\d)/, '$1Folge $2'); // "Tony Ballard-F84"
  r = r.replace(new RegExp(`^[ ,:-]*(${esc(series)})?[ ,:(\\[-]*Teil ?(\\d)`, 'i'), ' Folge $2'); // "Planet Eden [Teil 6]"
  r = r.replace(new RegExp(`^[ :-]*(${esc(series)}[ :-]*)?`, 'i'), ''); // "Dorian Hunter - Dorian Hunter 20: ..."
  if (/^[^0-9(]*[a-zA-ZäöüÄÖÜß][^0-9]*Folge ?\d/i.test(r)) return null; // a side series ("John Sinclair Classics - Folge 12")
  let num;
  r = r.replace(/\(\s*(Folge|Teil) ?\d+ von \d+\s*\)/gi, ''); // "(Folge 1 von 2)" of a two-part story is not the number
  if (/Folge ?\d/i.test(r)) {
    num = r.match(/.*Folge ?0*(\d+(\.\d)?)/i)?.[1]; // the last one: "Teil 1 - Folge 99" is episode 99
    r = r.replace(/.*Folge ?\d+(\.\d)?\.?/i, '');
  } else {
    num = r.match(/^\(?0*(\d{1,3}(\.\d)?)\)?([ :.-]|$)/)?.[1];
    r = r.replace(/^\(?\d{1,3}(\.\d)?\)?/, '');
  }
  if (!num) return null;
  r = r.replace(/\[[^\]]*\]/g, '').replace(/^[\] :.)-]+/, '').replace(/^[^:,]{2,30}, [^:]{1,25}: /, '').replace(/-?16 ?BIT.*$/i, '')
    .replace(/-+[a-zA-Z0-9]*AUDIOBOOK.*$/i, '').replace(/\(?(19|20)\d{2}\)?/g, '').replace(/\b(MP3|FLAC|M4B|DE|German|AUDIOBOOK|ABOOK|WEB|CD)\b.*$/i, '')
    .replace(/[ :.,(\[-]+$/, '').replace(/ +/g, ' ').trim();
  if (!r || key(r) === key(series) || /^[[(]?Teil ?\d+[\])]?$/i.test(r)) r = `Teil ${num}`; // episodes without a title of their own
  return { n: num, title: r };
}

/** Episode numbers in the series folder: "17 - Titel", "35.1 - Titel" */
export async function ownedEpisodes(dir) {
  const names = await fs.readdir(path.join(LIBRARY_DIR, ...dir)).catch(() => []);
  return new Set(names.map((x) => x.match(/^0*(\d+(\.\d+)?)( |$)/)?.[1]).filter(Boolean));
}
// a whole number counts as there when N or N.x is
export const has = (owned, n) => owned.has(n) || (!n.includes('.') && [...owned].some((x) => x.startsWith(n + '.')));

/** Gaps in the numbering: the numbers below the highest that the folder lacks */
export function gapsOf(owned) {
  const max = Math.max(0, ...[...owned].map((x) => Math.floor(Number(x))));
  const out = [];
  for (let i = 1; i < max; i++) if (!has(owned, String(i))) out.push(i);
  return out;
}

const readTried = async () => new Set((await fs.readFile(TRIED, 'utf8').catch(() => '')).split('\n').filter(Boolean));

async function prowlarr(q) {
  const conf = state.settings.prowlarr;
  const u = new URL(`${trimUrl(conf.url)}/api/v1/search`);
  for (const [k, v] of Object.entries({ query: q, type: 'search', categories: '3000', limit: '1000' })) u.searchParams.set(k, v);
  const list = await fetchJson(u, { headers: { 'X-Api-Key': conf.apiKey, Accept: 'application/json' } }, 180e3);
  return Array.isArray(list) ? list : [];
}

/** Per episode number the release to take: no FLAC if there is another, then the largest; packs and outliers out */
export function pickReleases(series, results, tried) {
  const cands = [];
  for (const r of results) {
    const size = Number(r.size) || 0;
    if (!(size > 20e6 && size < 2e9) || !r.downloadUrl) continue;
    const p = parseEpisode(series, r.title || '');
    if (!p || tried.has(`${series}|${p.n}|${r.title}`)) continue;
    cands.push({ ...p, size, link: r.downloadUrl, release: r.title, flac: /flac/i.test(r.title) ? 1 : 0 });
  }
  // more than 2.5x the median: mostly packs under a single episode's name
  const sizes = cands.map((c) => c.size).sort((a, b) => a - b);
  const median = sizes.length ? sizes[Math.floor((sizes.length - 1) / 2)] : 0;
  const best = new Map();
  for (const c of cands.filter((x) => x.size <= 2.5 * median).sort((a, b) => a.flac - b.flac || b.size - a.size)) {
    if (!best.has(c.n)) best.set(c.n, c);
  }
  return [...best.values()].sort((a, b) => Number(a.n) - Number(b.n));
}

/** Episode numbers of the series SABnzbd is loading or has loaded (the RSS feed fetches new ones too) */
async function inSab(series) {
  const [q, h] = await Promise.all([
    sab({ mode: 'queue', cat: RADIO_CATEGORY, limit: 500 }),
    sab({ mode: 'history', cat: RADIO_CATEGORY, limit: 500 }),
  ]);
  const names = [...(q.queue?.slots || []).map((s) => s.filename), ...(h.history?.slots || []).filter((s) => s.status !== 'Failed').map((s) => s.name)];
  return new Set(names.map((x) => parseEpisode(series, x || '')?.n).filter(Boolean));
}

/**
 * What SABnzbd does with the series' episodes right now: loading (with percent and time left), being
 * unpacked or filed, or failed. Queue and history are read once for all series (5 s cache).
 */
export async function sabEpisodes(series, owned) {
  const { queue, history } = await cached('radio:sab', 5e3, async () => {
    const [q, h] = await Promise.all([sab({ mode: 'queue', cat: RADIO_CATEGORY, limit: 500 }), sab({ mode: 'history', cat: RADIO_CATEGORY, limit: 100 })]);
    return { queue: q.queue?.slots || [], history: h.history?.slots || [] };
  });
  const out = new Map();
  for (const x of history) {
    const { n, title } = parseEpisode(series, x.name || '') || {};
    if (!n || has(owned, n) || out.has(n)) continue;
    // done but not in the folder yet: the import script is still at it - for an hour, then it is something else
    if (x.status === 'Completed' && Date.now() / 1000 - Number(x.completed || 0) > 3600) continue;
    out.set(n, { n, title, state: x.status === 'Failed' ? 'failed' : 'processing' });
  }
  for (const x of queue) {
    const { n, title } = parseEpisode(series, x.filename || '') || {};
    if (!n || has(owned, n)) continue;
    out.set(n, { n, title, state: 'loading', progress: Number(x.percentage) || 0, timeleft: x.timeleft || '' });
  }
  return [...out.values()];
}

const results = new Map(); // series key -> the last search, also of series nobody follows

/**
 * Looks for the episodes the library lacks; `grab` sends them to SABnzbd. `budget` limits downloads.
 * Returns { checkedAt, missing: [{ n, title, state: 'grabbed' | 'loading' | 'found' }] }.
 */
const running = new Map(); // series key -> the search in flight: two at once would grab the same episodes twice
export function checkRadioSeries(s, opts = {}) {
  if (running.has(s.key)) return running.get(s.key);
  const p = searchRadioSeries(s, opts).finally(() => running.delete(s.key));
  running.set(s.key, p);
  return p;
}
async function searchRadioSeries({ key: k, name, dir }, { grab = false, budget = PER_RUN } = {}) {
  const series = dir[dir.length - 1] || name;
  const raw = [];
  // "Outer Space" alone finds mostly music, "Der Sohn des Hades" with the article nothing
  const owned = await ownedEpisodes(dir);
  // episodes the publisher lists as out but the library lacks: asked for by number, the newest 5
  const today = new Date().toISOString().slice(0, 10);
  const due = (lastCatalog(k)?.episodes || []).filter((e) => !has(owned, e.n) && (!e.date || e.date <= today)).slice(-5).map((e) => `${series} ${e.n}`);
  for (const q of [...new Set([series, `${series} Folge`, series.replace(/^(Der|Die|Das) /, ''), ...due])]) raw.push(...await prowlarr(q));
  const unique = [...new Map(raw.map((r) => [r.guid || r.downloadUrl, r])).values()];
  const tried = await readTried();
  const loading = await inSab(series).catch(() => new Set());
  const missing = [];
  let grabbed = 0;
  for (const c of pickReleases(series, unique, tried)) {
    if (has(owned, c.n)) continue;
    if (loading.has(c.n)) { missing.push({ n: c.n, title: c.title, state: 'loading' }); continue; }
    if (grab && grabbed < budget) {
      const d = await sab({ mode: 'addurl', name: c.link, nzbname: `${series} - Folge ${c.n} ${c.title}`.trim(), cat: RADIO_CATEGORY });
      if (d.status) {
        await fs.appendFile(TRIED, `${series}|${c.n}|${c.release}\n`);
        grabbed++;
        missing.push({ n: c.n, title: c.title, state: 'grabbed' });
        continue;
      }
    }
    missing.push({ n: c.n, title: c.title, state: 'found' });
  }
  if (grabbed) log(`Radio play ${series}: ${grabbed} episode(s) sent to SABnzbd`);
  const out = { checkedAt: new Date().toISOString(), missing, grabbed };
  results.set(k, out);
  return out;
}
export const lastRadioCheck = (k) => results.get(k) || null;

const offered = new Map(); // id the page got -> the release behind it; the download link stays here
/** The releases of one episode, to pick by hand; the one the automatic search would take is marked ok */
export async function episodeReleases({ name, dir }, n) {
  const series = dir[dir.length - 1] || name;
  const raw = [];
  for (const q of [`${series} ${n}`, `${series} Folge ${n}`]) raw.push(...await prowlarr(q));
  const list = [...new Map(raw.map((r) => [r.guid || r.downloadUrl, r])).values()]
    .filter((r) => r.downloadUrl && parseEpisode(series, r.title || '')?.n === String(n));
  const best = pickReleases(series, list, new Set()).find((c) => c.n === String(n));
  if (offered.size > 2000) offered.clear();
  return list.sort((a, b) => (b.size || 0) - (a.size || 0)).map((r) => {
    const id = String(r.guid || r.downloadUrl);
    offered.set(id, { link: r.downloadUrl, release: r.title, series, n: String(n), title: parseEpisode(series, r.title).title });
    const ok = r.downloadUrl === best?.link;
    return { guid: id, title: r.title, size: r.size, indexer: r.indexer, pubDate: r.publishDate, protocol: 'usenet', score: ok ? 100 : 50, ok, plus: [], minus: [] };
  });
}
/** Sends the picked release to SABnzbd like the automatic search does */
export async function grabEpisode(id) {
  const r = offered.get(String(id));
  if (!r) return null;
  const d = await sab({ mode: 'addurl', name: r.link, nzbname: `${r.series} - Folge ${r.n} ${r.title}`.trim(), cat: RADIO_CATEGORY });
  if (!d.status) throw new Error('SABnzbd did not take the release');
  await fs.appendFile(TRIED, `${r.series}|${r.n}|${r.release}\n`);
  log(`Radio play ${r.series}: episode ${r.n} picked by hand`);
  return { ok: true, n: r.n };
}

/** Failed downloads of the radio play category leave with their files - only that category, the other apps need their history */
async function clearFailed() {
  const h = await sab({ mode: 'history', failed_only: 1, cat: RADIO_CATEGORY, limit: 500 });
  const ids = (h.history?.slots || []).map((s) => s.nzo_id);
  if (ids.length) { await sab({ mode: 'history', name: 'delete', value: ids.join(','), del_files: 1 }); log(`Radio plays: ${ids.length} failed download(s) cleared`); }
}

const EVERY = 12 * 3600e3;
let lastRun = 0;
/** The followed radio plays, twice a day: missing episodes to SABnzbd */
export async function runRadioPlays(seriesOf, { force = false } = {}) {
  // one search per series, the longest unchecked first: what the budget cut off comes next run
  const follows = [...new Map(state.follows.filter((f) => f.kind === 'radio').map((f) => [f.libraryKey, f])).values()]
    .sort((a, b) => String(a.lastCheck?.checkedAt || '').localeCompare(String(b.lastCheck?.checkedAt || '')));
  if (!follows.length || !state.settings.prowlarr?.url || (!force && Date.now() - lastRun < EVERY)) return;
  lastRun = Date.now();
  await clearFailed().catch((e) => log('Radio plays: clearing failed downloads failed:', e.message));
  let budget = PER_RUN;
  for (const f of follows) {
    if (budget <= 0) break;
    const s = await seriesOf(f.libraryKey);
    if (!s) continue;
    try {
      const r = await checkRadioSeries(s, { grab: true, budget });
      budget -= r.grabbed;
      for (const x of state.follows) if (x.kind === 'radio' && x.libraryKey === f.libraryKey) x.lastCheck = r;
    } catch (e) { log(`Radio play ${f.name}:`, e.message); }
  }
}
