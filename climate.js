// WeatherTV — climate layers data — updated 2026-12-11T01:10:00Z build.1796951400
//
//   GET /api/great-lakes-temps   Each Great Lake's average surface temperature today vs the
//                                1995–(last year) average for this date. NOAA GLERL GLSEA
//                                daily statistics (avgtemps-<lake>_1995-<year>_F.csv: day-of-year,
//                                "Average (1995-YYYY)", this year). Cached 6 h.
//   GET /api/sst-anom-point?lat&lon  Exact ocean-temperature departure at one point (NOAA OISST via NCEI
//                                ERDDAP) — for spots past the ±5.4°F ends of the NASA map's color scale.
//   GET /api/sea-level-trends    How fast the sea has risen at each long-running NOAA tide gauge
//                                (CO-OPS sealvltrends, inches per decade). Cached 7 days.
//
// Both serve the last good copy if NOAA is slow, and answer 502 only if there has never been one.

const UA = { 'User-Agent': 'WeatherTV/1.0 (+https://watchweathertv.com)' };
const LAKES = [
  { id: 's', name: 'Lake Superior', lat: 47.6, lon: -87.4 },
  { id: 'm', name: 'Lake Michigan', lat: 43.9, lon: -87.0 },
  { id: 'h', name: 'Lake Huron',    lat: 44.9, lon: -82.3 },
  { id: 'e', name: 'Lake Erie',     lat: 42.2, lon: -81.3 },
  { id: 'o', name: 'Lake Ontario',  lat: 43.65, lon: -77.8 },
  { id: 'c', name: 'Lake St. Clair', lat: 42.45, lon: -82.7 },
];

async function get(url, ms) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms || 25000);
  try {
    const r = await fetch(url, { headers: UA, signal: ac.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(t); }
}

// "day,Average (1995-2025),2026" → newest day that has a value this year
function parseLake(csv, year) {
  const rows = csv.replace(/\r/g, '').split('\n').filter(l => l.trim()).map(l => l.split(','));
  if (rows.length < 10) return null;
  const head = rows[0].map(h => h.trim());
  const avgCol = head.findIndex(h => /average/i.test(h));
  let yrCol = head.findIndex(h => h === String(year));
  if (yrCol < 0) yrCol = head.length - 1;
  if (avgCol < 0 || yrCol === avgCol) return null;
  const period = (head[avgCol].match(/\d{4}\s*-\s*\d{4}/) || [''])[0].replace(/\s/g, '');
  let best = null;
  for (const r of rows.slice(1)) {
    const day = parseInt(r[0], 10), v = parseFloat(r[yrCol]), n = parseFloat(r[avgCol]);
    if (Number.isFinite(day) && Number.isFinite(v) && Number.isFinite(n)) best = { day, temp: v, normal: n };
  }
  if (!best) return null;
  const date = new Date(Date.UTC(year, 0, best.day)).toISOString().slice(0, 10);
  return { ...best, date, period, diff: +(best.temp - best.normal).toFixed(1), temp: +best.temp.toFixed(1), normal: +best.normal.toFixed(1) };
}

module.exports = function climate(app) {
  // ── Great Lakes ───────────────────────────────────────────────────────────
  let lakes = null, lakesAt = 0, lakesBusy = null;
  async function buildLakes() {
    const now = new Date(), Y = now.getUTCFullYear();
    const out = [];
    for (const L of LAKES) {
      let row = null;
      for (const y of [Y, Y - 1]) {            // early January: this year's file may not exist yet
        try {
          const csv = await get(`https://apps.glerl.noaa.gov/coastwatch/webdata/statistic/csv/avgtemps-${L.id}_1995-${y}_F.csv`);
          row = parseLake(csv, y);
          if (row) break;
        } catch (e) { /* try last year's file */ }
      }
      if (row) out.push({ id: L.id, name: L.name, lat: L.lat, lon: L.lon, ...row });
    }
    if (!out.length) throw new Error('no lake data');
    return { lakes: out, source: 'NOAA GLERL GLSEA', updated: now.toISOString() };
  }
  app.get('/api/great-lakes-temps', async (req, res) => {
    try {
      if (!lakes || Date.now() - lakesAt > 6 * 3600e3) {
        lakesBusy = lakesBusy || buildLakes().then(d => { lakes = d; lakesAt = Date.now(); })
          .catch(e => { console.warn('[climate] lakes:', e.message); if (lakes) lakesAt = Date.now() - 5 * 3600e3; })
          .finally(() => { lakesBusy = null; });
        if (!lakes) await lakesBusy;
      }
      if (!lakes) return res.status(502).json({ error: 'Great Lakes temperatures unavailable right now' });
      res.set('Cache-Control', 'public, max-age=1800');
      res.json(lakes);
    } catch (e) { res.status(502).json({ error: 'Great Lakes temperatures unavailable right now' }); }
  });

  // ── Sea level trends ──────────────────────────────────────────────────────
  let slr = null, slrAt = 0, slrBusy = null;
  async function buildSlr() {
    const j = JSON.parse(await get('https://api.tidesandcurrents.noaa.gov/dpapi/prod/webapi/product/sealvltrends.json?affil=US'));
    const list = (j.SeaLvlTrends || []).filter(s => Number.isFinite(s.trend) && Number.isFinite(s.latitude)).map(s => ({
      id: s.stationId, name: s.stationName, lat: s.latitude, lon: s.longitude,
      trend: s.trend,                         // inches per decade
      err: s.trendError, start: (s.startDate || '').slice(-4), end: (s.endDate || '').slice(-4),
    }));
    if (!list.length) throw new Error('no stations');
    return { stations: list, units: 'inches/decade', source: 'NOAA CO-OPS', updated: new Date().toISOString() };
  }
  app.get('/api/sea-level-trends', async (req, res) => {
    try {
      if (!slr || Date.now() - slrAt > 7 * 86400e3) {
        slrBusy = slrBusy || buildSlr().then(d => { slr = d; slrAt = Date.now(); })
          .catch(e => { console.warn('[climate] sea level:', e.message); })
          .finally(() => { slrBusy = null; });
        if (!slr) await slrBusy;
      }
      if (!slr) return res.status(502).json({ error: 'Sea level trends unavailable right now' });
      res.set('Cache-Control', 'public, max-age=86400');
      res.json(slr);
    } catch (e) { res.status(502).json({ error: 'Sea level trends unavailable right now' }); }
  });
  // ── Exact ocean-temperature departure for one point (used where the NASA map's colors max out) ──
  // NOAA NCEI ERDDAP, OISST v2.1 preliminary (daily, 1/4°): anom (°C vs 1991–2020) and sst (°C).
  // The newest day can still be empty, so ask for the last 3 days and take the newest real value.
  const sstPts = new Map();
  app.get('/api/sst-anom-point', async (req, res) => {
    const lat = Math.round(parseFloat(req.query.lat) * 4) / 4, lon = Math.round(parseFloat(req.query.lon) * 4) / 4;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 89.875) return res.status(400).json({ error: 'lat and lon required' });
    const lon360 = ((lon % 360) + 360) % 360, key = lat + ',' + lon360, hit = sstPts.get(key);
    if (hit && Date.now() - hit.at < 6 * 3600e3) return res.json(hit.d);
    try {
      const sel = `[last-2:1:last][(0.0)][(${lat})][(${lon360})]`;   // index form: (last-2) in parens would mean 2 seconds
      const url = 'https://www.ncei.noaa.gov/erddap/griddap/ncdc_oisst_v2_avhrr_prelim_by_time_zlev_lat_lon.json?'
        + encodeURIComponent('anom' + sel + ',sst' + sel).replace(/%2C/g, ',');
      const j = JSON.parse(await get(url, 15000));
      const c = j.table.columnNames, rows = j.table.rows.filter(r => r[c.indexOf('anom')] != null).sort((a, b) => a[0] < b[0] ? 1 : -1);
      const r = rows[0];
      const d = r ? { anomC: Math.round(r[c.indexOf('anom')] * 100) / 100, sstC: Math.round(r[c.indexOf('sst')] * 100) / 100, date: String(r[0]).slice(0, 10), source: 'NOAA OISST (25 km)' } : { none: true };
      if (sstPts.size > 5000) sstPts.delete(sstPts.keys().next().value);
      sstPts.set(key, { at: Date.now(), d });
      res.set('Cache-Control', 'public, max-age=3600');
      res.json(d);
    } catch (e) { res.status(502).json({ error: 'Point reading unavailable right now' }); }
  });
};
module.exports.parseLake = parseLake;
