// WeatherTV — White Christmas Watch — updated 2026-12-01T23:20:00Z build.1796167200
//
// Radar layer (Seasonal ▸ Holiday): every NOAA first-order weather station gets the
// chance of a white Christmas (1 inch or more of snow on the ground on Dec 25),
// moving from history to forecast as the day gets closer:
//
//   1. Normal odds   — NOAA NCEI 1991–2020 Climate Normals, % of Christmases with
//                      1"+ snow depth (whitexmas-normals.csv, from NCEI's
//                      "Christmas_day_snow_statistics_1991-2020" spreadsheet).
//   2. The lean      — NOAA Climate Prediction Center temperature outlook whose
//                      dates include Dec 25, shortest lead first: 6–10 day, then
//                      8–14 day, then Week 3–4 (GIS KML/KMZ, ftp.cpc.ncep.noaa.gov).
//   3. Snow now      — NOAA GFS snow depth at the start of the run (Open-Meteo).
//   4. The forecast  — NOAA GFS snow depth for Christmas morning, once the 16-day
//                      GFS reaches Dec 25 (about Dec 9); it counts for more every
//                      day after that.
//
//   GET /api/whitexmas   { target, phase, outlook:{…, polys}, cities:[…], sources, updated }
//
// The server refreshes on its own every 3 hours (Nov 25 – Dec 27) and keeps the
// last result in Redis, so viewers never wait on NOAA.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const KEY = 'wtv:whitexmas:v1';
const REFRESH_MS = 3 * 3600 * 1000;
const UA = { 'User-Agent': 'WeatherTV/1.0 (+https://watchweathertv.com)' };
const CPC = 'https://ftp.cpc.ncep.noaa.gov/GIS/us_tempprcpfcst/';
// Shortest lead first: the first one whose dates include Christmas is used
const OUTLOOKS = [
  { id: '610', name: '6–10 Day Outlook', url: CPC + '610temp_latest.kmz' },
  { id: '814', name: '8–14 Day Outlook', url: CPC + '814temp_latest.kmz' },
  { id: 'wk34', name: 'Week 3–4 Outlook', url: CPC + 'wk34temp_latest.kml' },
];

// ── Stations ───────────────────────────────────────────────────────────────
// Second stations in the same city (the main one is kept)
const SKIP = new Set(['03125', '03952', '13872', '13958', '13960', '14732', '14814', '14838', '53917', '92811', '93738', '93837', '94290', '94789']);
// Station names → the place people know
const NAMES = {
  '03103': 'Flagstaff', '03104': 'Coachella Valley', '03145': 'Yuma', '03160': 'Mercury', '03812': 'Asheville', '03820': 'Augusta',
  '03841': 'Oak Ridge', '03859': 'Bluefield', '03860': 'Huntington', '03870': 'Greenville–Spartanburg', '03872': 'Beckley',
  '03881': 'Centreville', '03889': 'Jackson', '03927': 'Dallas–Fort Worth', '03940': 'Jackson', '03945': 'Columbia', '03947': 'Kansas City',
  '03959': 'Bartlesville', '04781': 'Islip', '12850': 'Key West', '12923': 'Galveston', '12960': 'Houston', '13702': 'Hampton',
  '13713': 'Goldsboro', '13721': 'Patuxent River', '13722': 'Raleigh–Durham', '13723': 'Greensboro', '13729': 'Elkins',
  '13743': 'Washington DC', '13754': 'Cherry Point', '13766': 'Manteo', '13769': 'Virginia Beach', '13773': 'Quantico',
  '13781': 'Wilmington', '13802': 'Belleville', '13865': 'Meridian', '13866': 'Charleston', '13870': 'Alma', '13874': 'Atlanta',
  '13877': 'Tri-Cities', '13878': 'Brunswick', '13881': 'Charlotte', '13882': 'Chattanooga', '13891': 'Knoxville', '13893': 'Memphis',
  '13897': 'Nashville', '13904': 'Austin', '13963': 'Little Rock', '13964': 'Fort Smith', '13967': 'Oklahoma City', '13970': 'Baton Rouge',
  '13994': 'St. Louis', '14711': 'Harrisburg', '14734': 'Newark', '14743': 'Canton', '14753': 'Boston (Blue Hill)', '14755': 'Mt. Washington',
  '14764': 'Portland', '14765': 'Providence', '14771': 'Syracuse', '14804': 'Mt. Clemens', '14821': 'Columbus', '14826': 'Flint',
  '14827': 'Fort Wayne', '14836': 'Lansing', '14837': 'Madison', '14839': 'Milwaukee', '14842': 'Peoria', '14845': 'Saginaw',
  '14847': 'Sault Ste. Marie', '14848': 'South Bend', '14891': 'Mansfield', '14895': 'Akron–Canton', '14897': 'Wausau', '14914': 'Fargo',
  '14918': 'International Falls', '14922': 'Minneapolis–St. Paul', '14926': 'St. Cloud', '14941': 'Norfolk', '14942': 'Omaha',
  '14943': 'Sioux City', '14950': 'Ottumwa', '22501': 'Kauai', '22519': 'Kaneohe', '22534': 'Molokai', '22536': 'Lihue',
  '23009': 'Roswell', '23023': 'Midland–Odessa', '23051': 'Clayton', '23062': 'Denver', '23066': 'Grand Junction', '23154': 'Ely',
  '23161': 'Barstow', '23169': 'Las Vegas', '23185': 'Reno', '24020': 'Hayes Center', '24021': 'Lander', '24028': 'Scottsbluff',
  '24032': 'Valentine', '24033': 'Billings', '24089': 'Casper', '24119': 'Battle Mountain', '24131': 'Boise', '24139': 'Drummond',
  '24149': 'Lewiston', '24213': 'Eureka', '24225': 'Medford', '24233': 'Seattle', '24243': 'Yakima', '24255': 'Whidbey Island',
  '24284': 'North Bend', '25329': 'Petersburg', '25339': 'Yakutat', '25713': 'St. Paul Island', '26442': 'Valdez', '26529': 'Tanana',
  '26510': 'McGrath', '26616': 'Kotzebue', '26617': 'Nome', '27502': 'Utqiaġvik', '93037': 'Colorado Springs', '93058': 'Pueblo', '93112': 'San Diego',
  '93193': 'Fresno', '93720': 'Salisbury', '93721': 'Baltimore', '93727': 'Jacksonville', '93739': 'Wallops Island', '93814': 'Cincinnati',
  '93820': 'Lexington', '93822': 'Springfield', '93831': 'Beaufort', '93842': 'Columbus', '93914': 'Palestine', '93919': 'McComb',
  '93993': 'Fayetteville', '94012': 'Havre', '94014': 'Williston', '94143': 'Idaho Falls', '94702': 'Bridgeport', '94728': 'New York City',
  '94814': 'Houghton Lake', '94822': 'Rockford', '94823': 'Pittsburgh', '94830': 'Toledo', '94846': 'Chicago', '94847': 'Detroit',
  '94849': 'Alpena', '94850': 'Marquette', '94860': 'Grand Rapids', '94911': 'Yankton',
};
// Bigger places are drawn first when the map is zoomed out
const MAJOR = new Set(['94846', '14839', '14922', '94847', '94728', '13743', '93721', '13739', '14733', '14820', '94823', '93814', '13994', '03947',
  '14942', '14933', '23062', '24127', '23169', '24233', '24157', '24131', '23185', '23050', '23044', '13967', '03927', '12960', '12921', '13904',
  '12916', '13874', '13881', '13897', '13893', '13891', '12815', '12839', '93821', '93819', '14821', '14765', '14753', '14742', '14764', '14735',
  '14768', '14771', '14837', '14898', '14913', '14914', '24011', '14944', '24090', '24033', '24018', '93037', '26451', '26411', '22536', '24225',
  '93193', '93112', '14860', '94860', '94850', '14936', '14920', '14826', '24143', '24153', '13722', '14734']);
const STRIP = new Set(['AP', 'INTL', 'RGNL', 'MUNI', 'FLD', 'AIRFIELD', 'AIRPORT', 'REGIONAL', 'CO', 'NAS', 'MCAS', 'AFB', 'WSO', 'WFO', 'TWR',
  'WSFO', 'GTR', 'DWTN', 'WWTP', 'MEM', 'JETPORT', 'EXPRESS', 'TERMINAL', 'AIR', 'PK']);
function prettyName(id, raw) {
  if (NAMES[id]) return NAMES[id];
  const w = raw.split(/\s+/);
  while (w.length > 1 && (STRIP.has(w[w.length - 1]) || /^\d/.test(w[w.length - 1]))) w.pop();
  return w.map(x => x === 'ST' ? 'St.' : x === 'FT' ? 'Fort' : x === 'MT' ? 'Mt.' : x.charAt(0) + x.slice(1).toLowerCase()).join(' ');
}
function loadStations() {
  const csv = fs.readFileSync(path.join(__dirname, 'whitexmas-normals.csv'), 'utf8');
  return csv.trim().split(/\r?\n/).map(line => {
    const [ghcn, lat, lon, st, name, pct] = line.split(',');
    const id = ghcn.slice(3);
    return { id, lat: +lat, lon: +lon, st, name: prettyName(id, name), normal: +pct, major: MAJOR.has(id) };
  }).filter(s => !SKIP.has(s.id));
}

// ── Small helpers ──────────────────────────────────────────────────────────
async function get(url, asBuffer, ms) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms || 30000);
  try {
    const r = await fetch(url, { headers: UA, signal: ac.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
    return asBuffer ? Buffer.from(await r.arrayBuffer()) : await r.text();
  } finally { clearTimeout(t); }
}
// The first .kml file inside a .kmz (a zip)
function kmlFromKmz(buf) {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('kmz: not a zip');
  const n = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nl).toString('utf8');
    p += 46 + nl + el + cl;
    if (!/\.kml$/i.test(name)) continue;
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const data = buf.slice(start, start + csize);
    return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
  }
  throw new Error('kmz: no kml inside');
}
const mdY = (s) => { const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };

// CPC outlook KML → { issued, start, end, areas:[{cat, p, polys:[[outer, ...holes]]}] }
function parseOutlook(kml) {
  const head = kml.slice(0, 3000);
  const valid = /Valid:\s*([\d/]+)\s*-\s*([\d/]+)/.exec(head);
  const created = /Created:\s*([\d/]+)/.exec(head);
  const areas = [];
  kml.split('<Placemark').slice(1).forEach(pm => {
    const p = +((/<td>Probability<\/td>\s*<td>([\d.]+)<\/td>/.exec(pm) || [])[1] || 0);
    const cat = ((/<td>Category<\/td>\s*<td>([A-Za-z]+)<\/td>/.exec(pm) || [])[1] || '').toLowerCase();
    const polys = [];
    (pm.match(/<Polygon>[\s\S]*?<\/Polygon>/g) || []).forEach(poly => {
      const ring = (s) => s.trim().split(/\s+/).map(c => { const [x, y] = c.split(','); return [+x, +y]; }).filter(c => isFinite(c[0]) && isFinite(c[1]));
      const outer = /<outerBoundaryIs>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/.exec(poly);
      if (!outer) return;
      const holes = [...poly.matchAll(/<innerBoundaryIs>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/g)].map(m => ring(m[1]));
      polys.push([ring(outer[1]), ...holes]);
    });
    if (polys.length && p) areas.push({ cat, p, polys });
  });
  if (!areas.length) throw new Error('outlook: no areas');
  return { issued: mdY(created && created[1]), start: mdY(valid && valid[1]), end: mdY(valid && valid[2]), areas };
}
function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
// The outlook at a spot: the strongest area that covers it (areas are drawn nested)
function leanAt(outlook, lat, lon) {
  let best = null;
  for (const a of outlook.areas) {
    if (best && a.p <= best.p) continue;
    if (a.polys.some(([outer, ...holes]) => inRing(lon, lat, outer) && !holes.some(h => inRing(lon, lat, h)))) best = a;
  }
  if (!best || best.cat === 'ec' || best.cat === 'normal') return { cat: best ? best.cat : 'ec', p: best ? best.p : 33 };
  return { cat: best.cat, p: best.p };
}
// Islands and slivers smaller than about half a degree aren't worth sending
function bigRing(ring) { let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (const [x, y] of ring) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return (x1 - x0) > 0.5 || (y1 - y0) > 0.5; }
const big = (pl) => bigRing(pl[0]);
// Fewer points for the browser (shading only, so a rough outline is plenty)
function thin(ring, max) {
  if (ring.length <= max) return ring.map(([x, y]) => [+y.toFixed(2), +x.toFixed(2)]);
  const step = ring.length / max, out = [];
  for (let i = 0; i < ring.length; i += step) { const [x, y] = ring[Math.floor(i)]; out.push([+y.toFixed(2), +x.toFixed(2)]); }
  return out;
}

// ── The odds ───────────────────────────────────────────────────────────────
function christmasOf(now) {
  const y = now.getUTCMonth() === 11 && now.getUTCDate() > 26 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  return y + '-12-25';
}
// Normal odds, nudged by the outlook, then (once the GFS reaches it) the forecast
function chanceFor(s, lean, depthNowIn, depthXmasIn, leadDays) {
  let c = s.normal;
  // The lean scales the normal odds: warmer takes away, colder adds. Both work as a share
  // of the normal odds, so a colder outlook can't make snow where Christmas is almost
  // never white (San Antonio stays near 0%) — it takes a storm, not just a cold week.
  const tilt = lean ? Math.min(0.45, Math.max(0, (lean.p - 33) / 37 * 0.45)) : 0;
  if (lean && lean.cat === 'above') c *= 1 - tilt;
  if (lean && lean.cat === 'below') c *= 1 + tilt;
  // Snow already down helps if Christmas is close (it can melt in a week or two)
  if (depthNowIn != null && depthNowIn >= 1 && c < 95) {
    const keep = Math.max(0, 1 - leadDays / 21) * Math.min(1, depthNowIn / 6);
    c += (95 - c) * keep * 0.6;
  }
  // The forecast for Christmas morning, weighted more every day closer
  if (depthXmasIn != null && leadDays <= 16) {
    const fc = depthXmasIn >= 3 ? 90 : depthXmasIn >= 1 ? 75 : depthXmasIn >= 0.4 ? 40 : 6;
    const w = Math.max(0, Math.min(0.9, (16 - leadDays) / 13));
    c = c * (1 - w) + fc * w;
  }
  return Math.max(0, Math.min(99, Math.round(c)));
}
const verdictOf = (c) => c >= 70 ? 'Likely white' : c >= 45 ? 'Toss-up' : c >= 20 ? 'Leaning green' : 'Likely green';

// ── GFS snow depth (Open-Meteo), 50 places a call ──────────────────────────
async function gfsDepths(stations, target) {
  const out = new Map();
  for (let i = 0; i < stations.length; i += 50) {
    const chunk = stations.slice(i, i + 50);
    const url = 'https://api.open-meteo.com/v1/gfs?latitude=' + chunk.map(s => s.lat.toFixed(2)).join(',')
      + '&longitude=' + chunk.map(s => s.lon.toFixed(2)).join(',')
      + '&hourly=snow_depth&forecast_days=16&timezone=GMT&length_unit=imperial';
    try {
      let j = JSON.parse(await get(url, false, 45000));
      if (!Array.isArray(j)) j = [j];
      j.forEach((r, k) => {
        const h = r && r.hourly; if (!h || !h.time) return;
        const ft = h.snow_depth || [];
        const firstOk = ft.findIndex(v => v != null);
        // Christmas morning in the US is about 13:00 UTC
        const xi = h.time.indexOf(target + 'T13:00');
        const toIn = (v) => v == null ? null : Math.round(v * 12 * 10) / 10;
        out.set(chunk[k].id, { now: firstOk >= 0 ? toIn(ft[firstOk]) : null, xmas: xi >= 0 ? toIn(ft[xi]) : null });
      });
    } catch (e) { console.warn('[whitexmas] GFS:', e.message); }
    await new Promise(r => setTimeout(r, 1500));
  }
  return out;
}

module.exports = function whitexmas(app, { rGet, rSet } = {}) {
  const STATIONS = loadStations();
  let latest = null, busy = false, lastError = null;

  async function pickOutlook(target) {
    for (const o of OUTLOOKS) {
      try {
        const raw = await get(o.url, /\.kmz$/.test(o.url), 60000);
        const ol = parseOutlook(Buffer.isBuffer(raw) ? kmlFromKmz(raw) : raw);
        if (ol.start && ol.end && ol.start <= target && target <= ol.end) return { ...ol, id: o.id, name: o.name };
      } catch (e) { console.warn('[whitexmas] outlook', o.id + ':', e.message); }
    }
    return null;
  }

  async function refresh() {
    if (busy) return; busy = true;
    try {
      const now = new Date(), target = christmasOf(now);
      const lead = Math.round((Date.parse(target + 'T13:00:00Z') - now.getTime()) / 86400000 * 10) / 10;
      const outlook = lead > 4 ? await pickOutlook(target) : null;            // the last few days are all forecast
      const depths = await gfsDepths(STATIONS, target);
      const cities = STATIONS.map(s => {
        const d = depths.get(s.id) || {};
        const lean = outlook ? leanAt(outlook, s.lat, s.lon) : null;
        const chance = chanceFor(s, lean, d.now, d.xmas, Math.max(0, lead));
        return { id: s.id, name: s.name, st: s.st, lat: s.lat, lon: s.lon, major: s.major || undefined, normal: s.normal,
          now: d.now, xmas: d.xmas, lean, chance, verdict: verdictOf(chance) };
      });
      const phase = lead > 16 ? 'outlook' : lead > 0.5 ? 'forecast' : lead > -1.5 ? 'christmas' : 'after';
      latest = {
        target, lead: Math.max(0, lead), phase, updated: now.toISOString(),
        outlook: outlook && { id: outlook.id, name: outlook.name, issued: outlook.issued, start: outlook.start, end: outlook.end,
          areas: outlook.areas.filter(a => a.cat === 'above' || a.cat === 'below').map(a => ({ cat: a.cat, p: a.p, polys: a.polys.filter(big).map(pl => [pl[0], ...pl.slice(1).filter(ring => bigRing(ring))].map(r => thin(r, 70))) })) },
        cities,
        sources: [
          'Normal odds: NOAA NCEI 1991–2020 Climate Normals (1″+ snow depth on Dec 25)',
          outlook ? `Outlook: NOAA Climate Prediction Center ${outlook.name.toLowerCase()}, issued ${outlook.issued}, for ${outlook.start} to ${outlook.end}` : null,
          'Snow depth now and on Christmas morning: NOAA GFS (via Open-Meteo)',
        ].filter(Boolean),
      };
      lastError = null;
      if (rSet) try { await rSet(KEY, latest, 30 * 86400); } catch (_) {}
      console.log(`[whitexmas] ${cities.length} cities · ${phase} · outlook ${outlook ? outlook.id : 'none'} · lead ${lead}d`);
    } catch (e) { lastError = e.message; console.error('[whitexmas]', e.message); }
    finally { busy = false; }
  }
  const inSeason = () => { const d = new Date(), md = (d.getUTCMonth() + 1) * 100 + d.getUTCDate(); return md >= 1125 || md <= 105; };

  (async () => { if (rGet) try { const hit = await rGet(KEY); if (hit && hit.cities) latest = hit; } catch (_) {} })();
  setTimeout(() => { if (inSeason()) refresh(); }, 20000);
  setInterval(() => { if (inSeason()) refresh(); }, REFRESH_MS);

  app.get('/api/whitexmas', (req, res) => {
    res.set('Cache-Control', 'public, max-age=900');
    if (!latest) { if (inSeason()) refresh(); return res.status(503).json({ error: 'Getting the White Christmas numbers ready — try again in a minute.', status: lastError }); }
    res.json(latest);
  });
  return { refresh, _test: { parseOutlook, leanAt, kmlFromKmz, chanceFor, loadStations, christmasOf } };
};
