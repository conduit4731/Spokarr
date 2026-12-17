// Fork: a radio play series' episode list from its publisher, so new and coming episodes are known
// before an indexer has them. Holysoft: the series page in the shop. Contendo Media: the news feed,
// searched for the series. Read once a day, nothing is bought or loaded there.
import { parseEpisode } from './radioplay.mjs';
import { state } from './store.mjs';
import { log } from './util.mjs';

const HOSTS = { 'shop.holysoft.de': 'holysoft', 'contendomedia.de': 'contendo', 'www.contendomedia.de': 'contendo' };

/** The publisher of a pasted link, or null: only these two are read (no other host is fetched) */
export function publisherOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? HOSTS[u.hostname] || null : null;
  } catch { return null; }
}

const MONTHS = { januar: 1, februar: 2, märz: 3, maerz: 3, april: 4, mai: 5, juni: 6, juli: 7, august: 8, september: 9, oktober: 10, november: 11, dezember: 12 };
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const unhtml = (s) => s.replace(/&#8211;|&ndash;/g, '–').replace(/&amp;/g, '&').replace(/&#8217;/g, '’').replace(/&#0?39;/g, "'").replace(/&quot;/g, '"');

/** Holysoft series page: every product "<series-slug>-<n>-<title>-<id>", with "ab: 18.12.2026" when it is still to come */
export function parseHolysoft(html, url) {
  const slug = new URL(url).pathname.match(/serien\/(.+?)-\d+\/?$/)?.[1];
  if (!slug) return [];
  // the page loads some rows later from a JSON string: unescape it to read them like the rest
  const flat = html.replace(/\\"/g, '"').replace(/\\\//g, '/');
  const out = new Map();
  for (const p of flat.split(/<div id="pr_\d+" class="product_list_cont">/).slice(1)) {
    const n = p.match(new RegExp(`href="produkte/${slug}-(\\d+)-[^"]*"`))?.[1];
    if (!n || out.has(n)) continue;
    const d = p.match(/ab: (\d{2})\.(\d{2})\.(\d{4})/);
    out.set(n, { n, title: unhtml(p.match(/alt="([^"]*)"/)?.[1] || ''), date: d ? iso(d[3], d[2], d[1]) : null });
  }
  return [...out.values()];
}

/** Contendo feed items "Mord ist ihr Leben Folge 14 – Titel (VÖ 18. Dezember 2026)"; boxes "Folge 11 – 20" are left out */
export function parseContendo(xml, series) {
  const out = new Map();
  for (const raw of xml.match(/<item>[\s\S]*?<title>([^<]*)<\/title>/g) || []) {
    const t = unhtml(raw.match(/<title>([^<]*)<\/title>/)[1]);
    const d = t.match(/\((?:VÖ:? ?)?(\d{1,2})\. ([^\s)]+) (\d{4})\)/);
    const p = parseEpisode(series, t.replace(/\([^)]*\)\s*$/, '').replace(/ – /, ' - '));
    if (!p || out.has(p.n)) continue;
    const m = d && MONTHS[d[2].toLowerCase()];
    out.set(p.n, { n: p.n, title: p.title, date: m ? iso(d[3], m, d[1]) : null });
  }
  return [...out.values()];
}

async function text(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Spokarr)' }, signal: AbortSignal.timeout(30e3) });
  if (!r.ok) throw new Error(`${new URL(url).host} responded ${r.status}`);
  return r.text();
}

/** The episode list of one series: [{ n, title, date }] sorted by number */
export async function fetchCatalog(url, series) {
  const who = publisherOf(url);
  if (who === 'holysoft') return sortByN(parseHolysoft(await text(url), url));
  if (who === 'contendo') return sortByN(parseContendo(await text(`https://contendomedia.de/feed/?s=${encodeURIComponent(series)}`), series));
  return [];
}
const sortByN = (list) => list.sort((a, b) => Number(a.n) - Number(b.n));

const catalogs = new Map(); // series key -> { url, checkedAt, episodes }
export const lastCatalog = (key) => catalogs.get(key) || null;

/** Reads the list now, e.g. after the link was set */
export async function refreshCatalog(key, series) {
  const url = state.settings.general.radioSources?.[key];
  if (!url) { catalogs.delete(key); return null; }
  const out = { url, checkedAt: new Date().toISOString(), episodes: await fetchCatalog(url, series) };
  catalogs.set(key, out);
  return out;
}

const EVERY = 24 * 3600e3;
let lastRun = 0;
/** Once a day (and after a restart) every series with a publisher link */
export async function runCatalogs(seriesOf) {
  if (Date.now() - lastRun < EVERY) return;
  lastRun = Date.now();
  for (const key of Object.keys(state.settings.general.radioSources || {})) {
    const s = await seriesOf(key);
    if (s) await refreshCatalog(key, s.dir[s.dir.length - 1] || s.name).catch((e) => log(`Publisher list ${s.name}:`, e.message));
  }
}
