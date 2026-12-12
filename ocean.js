// WeatherTV — ocean temperature data (NOAA OISST v2.1) — updated 2026-12-12T21:30:00Z build.1797111000
//
//   GET /api/sst-anom-point?lat&lon   Water temperature and its departure from normal at one point.
//                                     Used where the radar's NASA map colors max out (±5.4°F).
//   GET /api/ocean-extremes           Today's standouts for the radar's 🚨 Ocean Extremes report:
//                                     most unusually warm and cold spots, the hottest water, and how
//                                     much ocean is at 90°F (32°C) or hotter vs a week ago.
//
// Source: NOAA OISST v2.1 daily, 1/4°, from NOAA PSL's OPeNDAP server (plain-text subsets, no key):
//   https://psl.noaa.gov/thredds/dodsC/Datasets/noaa.oisst.v2.highres/sst.day.{mean,anom}.YYYY.nc
// Normal = NOAA's 1991–2020 average for that date. The newest day can still be blank, so the
// newest day with data is used. NOAA NCEI's ERDDAP copy is the fallback for single points.

const UA = { 'User-Agent': 'WeatherTV/1.0 (+https://watchweathertv.com)' };
const PSL = 'https://psl.noaa.gov/thredds/dodsC/Datasets/noaa.oisst.v2.highres/';
const MISSING = (v) => !Number.isFinite(v) || Math.abs(v) > 100;

async function get(url, ms) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms || 30000);
  try {
    const r = await fetch(url, { headers: UA, signal: ac.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(t); }
}

// OPeNDAP ".ascii" → the values of the first array, in order (time, lat, lon)
function parseAscii(text) {
  const body = text.split(/\n-{10,}\n/)[1] || '';
  const sec = body.split(/\n\s*\n/)[0] || '';
  const out = [];
  for (const line of sec.split('\n').slice(1)) {
    const i = line.indexOf(',');
    if (i < 0) continue;
    for (const v of line.slice(i + 1).split(',')) out.push(parseFloat(v));
  }
  return out;
}

// How many days a year's file holds (cached an hour)
const lenCache = new Map();
async function daysIn(year) {
  const hit = lenCache.get(year);
  if (hit && Date.now() - hit.at < 3600e3) return hit.n;
  const dds = await get(`${PSL}sst.day.anom.${year}.nc.dds`, 15000);
  const m = /Float64 time\[time = (\d+)\]/.exec(dds);
  const n = m ? parseInt(m[1], 10) : 0;
  lenCache.set(year, { at: Date.now(), n });
  return n;
}
const dateOf = (year, idx) => new Date(Date.UTC(year, 0, 1 + idx)).toISOString().slice(0, 10);
const latIdx = (lat) => Math.max(0, Math.min(719, Math.round((lat + 89.875) / 0.25)));
const lonIdx = (lon) => ((Math.round((((lon % 360) + 360) % 360 - 0.125) / 0.25) % 1440) + 1440) % 1440;

// The newest day index that has data (checked once per hour on a small Pacific box)
const newestCache = { at: 0, v: null };
async function newestDay() {
  if (newestCache.v && Date.now() - newestCache.at < 3600e3) return newestCache.v;
  let year = new Date().getUTCFullYear(), n = 0;
  try { n = await daysIn(year); } catch (_) { n = 0; }
  if (n < 2) { year -= 1; n = await daysIn(year); }
  for (let i = n - 1; i >= Math.max(0, n - 4); i--) {
    const v = parseAscii(await get(`${PSL}sst.day.anom.${year}.nc.ascii?anom[${i}][${latIdx(0)}:4:${latIdx(2)}][${lonIdx(200)}:4:${lonIdx(202)}]`, 15000));
    if (v.some((x) => !MISSING(x))) { newestCache.v = { year, idx: i, date: dateOf(year, i), n }; newestCache.at = Date.now(); return newestCache.v; }
  }
  throw new Error('no recent OISST day');
}

// ── Named seas, for the report (first match wins: small seas before ocean basins) ─────────────
const SEAS = [
  ['Caspian Sea', 36, 47.5, 46.5, 55], ['Sea of Azov', 45, 47.5, 34.5, 39.5], ['Joseph Bonaparte Gulf', -15.5, -13, 127, 130],
  ['Persian Gulf', 23, 31, 47, 57], ['Red Sea', 12, 30, 32, 44], ['Gulf of Aden', 10, 16, 43, 52],
  ['Mediterranean Sea', 30, 46, -6, 36], ['Black Sea', 40, 47, 27, 42], ['Baltic Sea', 53, 66, 9, 30],
  ['Gulf of Mexico', 18, 31, -98, -81], ['Caribbean Sea', 9, 22, -88, -60], ['Gulf of California', 22, 32, -115, -106],
  ['Timor Sea', -15, -8, 122, 131], ['Arafura Sea', -12, -5, 131, 142], ['Gulf of Carpentaria', -18, -10, 135, 142],
  ['Banda Sea', -8, -3, 122, 133], ['Java Sea', -8, -3, 105, 118], ['Celebes Sea', 1, 8, 118, 126],
  ['Sulu Sea', 5, 12, 117, 123], ['South China Sea', 0, 23, 99, 121], ['East China Sea', 23, 33, 117, 131],
  ['Sea of Japan', 33, 52, 127, 142], ['Yellow Sea', 33, 41, 117, 127], ['Philippine Sea', 5, 30, 121, 145],
  ['Coral Sea', -30, -9, 142, 165], ['Tasman Sea', -47, -30, 147, 175], ['Andaman Sea', 5, 17, 92, 99],
  ['Bay of Bengal', 5, 23, 79, 92], ['Arabian Sea', 5, 25, 50, 78], ['Mozambique Channel', -27, -10, 34, 46],
  ['Gulf of Guinea', -5, 7, -10, 10], ['Gulf of Alaska', 50, 61, -160, -133], ['Bering Sea', 52, 66, 160, 180],
  ['Bering Sea', 52, 66, -180, -157], ['Labrador Sea', 50, 65, -65, -43], ['Hudson Bay', 51, 65, -95, -76],
  ['Equatorial Pacific (El Niño zone)', -5, 5, -170, -120], ['Equatorial Pacific (El Niño zone)', -5, 5, 190, 240],
  ['Off Peru and Ecuador', -15, 2, -92, -75], ['Off California', 22, 42, -130, -115], ['Gulf Stream', 30, 42, -80, -60],
];
function seaName(lat, lon) {
  const l180 = lon > 180 ? lon - 360 : lon, l360 = (lon + 360) % 360;
  for (const [n, a, b, c, d] of SEAS) {
    if (lat < a || lat > b) continue;
    if ((l180 >= c && l180 <= d) || (l360 >= c && l360 <= d)) return n;
  }
  const NS = lat > 10 ? 'North ' : lat < -10 ? 'South ' : 'Equatorial ';
  if (l180 >= 20 && l180 < 120 && lat < 30) return (lat < -10 ? 'South ' : '') + 'Indian Ocean';
  if (l180 >= -70 && l180 < 20) return NS + 'Atlantic';
  if (lat < -50) return 'Southern Ocean';
  return NS + 'Pacific';
}

// Greedy pick: best cells first, each at least `sep` degrees from the ones already picked
function pick(cells, score, n, sep) {
  const out = [];
  for (const c of [...cells].sort((a, b) => score(b) - score(a))) {
    if (out.some((o) => Math.hypot(o.lat - c.lat, Math.min(Math.abs(o.lon - c.lon), 360 - Math.abs(o.lon - c.lon)) * Math.cos(c.lat * Math.PI / 180)) < sep)) continue;
    out.push(c); if (out.length >= n) break;
  }
  return out;
}

module.exports = function ocean(app) {
  // ── One point ─────────────────────────────────────────────────────────────
  const pts = new Map();
  app.get('/api/sst-anom-point', async (req, res) => {
    const lat = Math.round(parseFloat(req.query.lat) * 4) / 4, lon = Math.round(parseFloat(req.query.lon) * 4) / 4;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 89.875) return res.status(400).json({ error: 'lat and lon required' });
    const key = latIdx(lat) + ',' + lonIdx(lon), hit = pts.get(key);
    if (hit && Date.now() - hit.at < 6 * 3600e3) return res.json(hit.d);
    let d = null;
    try {
      const nd = await newestDay(), i = latIdx(lat), j = lonIdx(lon), t = `[${Math.max(0, nd.idx - 2)}:1:${nd.idx}][${i}][${j}]`;
      const [a, s] = await Promise.all([get(`${PSL}sst.day.anom.${nd.year}.nc.ascii?anom${t}`, 15000), get(`${PSL}sst.day.mean.${nd.year}.nc.ascii?sst${t}`, 15000)]);
      const av = parseAscii(a), sv = parseAscii(s);
      for (let k = av.length - 1; k >= 0; k--) {
        if (MISSING(av[k]) || MISSING(sv[k])) continue;
        d = { anomC: Math.round(av[k] * 100) / 100, sstC: Math.round(sv[k] * 100) / 100, date: dateOf(nd.year, nd.idx - (av.length - 1 - k)), source: 'NOAA OISST (25 km)' };
        break;
      }
      if (!d) d = { none: true };
    } catch (e) {
      // Fallback: NOAA NCEI's ERDDAP copy of the same data
      try {
        const sel = `[last-2:1:last][(0.0)][(${lat})][(${((lon % 360) + 360) % 360})]`;
        const url = 'https://www.ncei.noaa.gov/erddap/griddap/ncdc_oisst_v2_avhrr_prelim_by_time_zlev_lat_lon.json?' + encodeURIComponent('anom' + sel + ',sst' + sel).replace(/%2C/g, ',');
        const j = JSON.parse(await get(url, 15000)), c = j.table.columnNames;
        const r = j.table.rows.filter((x) => x[c.indexOf('anom')] != null).sort((a, b) => a[0] < b[0] ? 1 : -1)[0];
        d = r ? { anomC: Math.round(r[c.indexOf('anom')] * 100) / 100, sstC: Math.round(r[c.indexOf('sst')] * 100) / 100, date: String(r[0]).slice(0, 10), source: 'NOAA OISST (25 km)' } : { none: true };
      } catch (_) { return res.status(502).json({ error: 'Point reading unavailable right now' }); }
    }
    if (pts.size > 5000) pts.delete(pts.keys().next().value);
    pts.set(key, { at: Date.now(), d });
    res.set('Cache-Control', 'public, max-age=3600');
    res.json(d);
  });

  // ── Ocean extremes report ─────────────────────────────────────────────────
  // A 1° sample of the world's oceans (60°S–60°N): ~43,000 points per field, a few hundred KB.
  let ext = null, extAt = 0, extBusy = null;
  async function grid(year, idx, field) {
    const v = field === 'anom' ? 'anom' : 'sst', f = field === 'anom' ? 'anom' : 'mean';
    return parseAscii(await get(`${PSL}sst.day.${f}.${year}.nc.ascii?${v}[${idx}][${latIdx(-59.875)}:4:${latIdx(59.875)}][0:4:1439]`, 45000));
  }
  async function buildExtremes() {
    const nd = await newestDay();
    // A week earlier (may be in last year's file in early January)
    let wy = nd.year, wi = nd.idx - 7;
    if (wi < 0) { wy -= 1; wi += await daysIn(wy); }
    const [anom, sst, sstWeek] = await Promise.all([grid(nd.year, nd.idx, 'anom'), grid(nd.year, nd.idx, 'sst'), grid(wy, wi, 'sst')]);
    const nLat = Math.round((latIdx(59.875) - latIdx(-59.875)) / 4) + 1, nLon = 360;
    const cells = [];
    let hot = 0, hotWeek = 0, hotIP = 0, hotIPWeek = 0;
    for (let a = 0; a < nLat; a++) {
      const lat = -59.875 + a * 1.0, km2 = 111.32 * 111.32 * Math.cos(lat * Math.PI / 180);
      for (let b = 0; b < nLon; b++) {
        const k = a * nLon + b, lon = 0.125 + b * 1.0;
        const an = anom[k], s = sst[k], sw = sstWeek[k];
        const ip = lon >= 40 && lon <= 180 && lat >= -30 && lat <= 30;   // Indo-Pacific warm pool
        if (!MISSING(sw) && sw >= 32) { hotWeek += km2; if (ip) hotIPWeek += km2; }
        if (MISSING(an) || MISSING(s)) continue;
        if (s >= 32) { hot += km2; if (ip) hotIP += km2; }
        cells.push({ lat: Math.round(lat * 1000) / 1000, lon: Math.round((lon > 180 ? lon - 360 : lon) * 1000) / 1000, anomC: Math.round(an * 100) / 100, sstC: Math.round(s * 100) / 100 });
      }
    }
    const tag = (c) => ({ ...c, place: seaName(c.lat, c.lon) });
    const r = (x) => Math.round(x);
    return {
      date: nd.date,
      warm: pick(cells.filter((c) => c.anomC >= 2), (c) => c.anomC, 8, 12).map(tag),
      cold: pick(cells.filter((c) => c.anomC <= -2), (c) => -c.anomC, 5, 12).map(tag),
      hottest: pick(cells.filter((c) => c.sstC >= 30.5), (c) => c.sstC, 6, 10).map(tag),
      hot90: { km2: r(hot), km2WeekAgo: r(hotWeek), indoPacificKm2: r(hotIP), indoPacificKm2WeekAgo: r(hotIPWeek) },
      normal: '1991–2020 average for this date', sample: '1° grid, 60°S–60°N',
      source: 'NOAA OISST v2.1 via NOAA PSL', updated: new Date().toISOString(),
    };
  }
  app.get('/api/ocean-extremes', async (req, res) => {
    try {
      if (!ext || Date.now() - extAt > 6 * 3600e3) {
        extBusy = extBusy || buildExtremes().then((d) => { ext = d; extAt = Date.now(); })
          .catch((e) => { console.warn('[ocean] extremes:', e.message); if (ext) extAt = Date.now() - 5 * 3600e3; })
          .finally(() => { extBusy = null; });
        if (!ext) await extBusy;
      }
      if (!ext) return res.status(502).json({ error: 'Ocean extremes unavailable right now' });
      res.set('Cache-Control', 'public, max-age=1800');
      res.json(ext);
    } catch (e) { res.status(502).json({ error: 'Ocean extremes unavailable right now' }); }
  });
};
module.exports._test = { parseAscii, seaName, latIdx, lonIdx, pick };
