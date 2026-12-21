// WeatherTV — Holiday Travel Forecast — updated 2026-12-21T12:55:00Z build.1798116900
//
// Radar layer (Seasonal ▸ Holidays): every travel day around a major holiday gets a
// Good / Fair / Poor rating across the lower 48, from 7 AM to 1 AM Eastern, for
// snow, ice, wind, heavy rain, fog and severe storms.
//
//   Weather:  ECMWF (the "Euro", Open-Meteo "ecmwf" endpoint), hourly, on a 1.25° grid over land —
//             the same model Max Velocity's travel maps use. NOAA GFS + HRRR is the backup if the Euro fails.
//   Storms:   NOAA Storm Prediction Center Day 1–3 categorical outlooks
//
//   GET /api/holiday-travel   { active, days:[{date,label,holiday}], grid, cells, data:{date:[[score,...why]]}, outline, next }
//
// Holidays and their travel days (Eastern dates):
//   New Year's       Dec 30 – Jan 2          Memorial Day   Fri – Mon
//   Independence Day Jul 2 – Jul 5           Labor Day      Fri – Mon
//   Thanksgiving     Tue, Wed, Thu, Sat, Sun  Christmas     Dec 22 – Dec 27
// The layer is live from 7 days before a holiday's first travel day through its last.
// Refreshed on the server every 6 hours while live (never per viewer); kept in Redis.

const fs = require('fs');
const path = require('path');

const KEY = 'wtv:holidaytravel:v1';
const UA = { 'User-Agent': 'WeatherTV/1.0 (+https://watchweathertv.com)' };
const STEP = 1.25, LAT0 = 25, LON0 = -125, NLAT = 20, NLON = 48;   // 25–48.75°N, 125–66.25°W
const LOWER48_SKIP = new Set(['AK', 'HI', 'PR', 'VI']);
const REFRESH_MS = 6 * 3600 * 1000;

// ── Calendar ────────────────────────────────────────────────────────────────
const ymd = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.toISOString().slice(0, 10); };
const addDays = (iso, n) => { const t = new Date(iso + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
function nthWeekday(y, m, wd, n) { const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); return 1 + ((wd - first + 7) % 7) + (n - 1) * 7; }
function lastWeekday(y, m, wd) { const last = new Date(Date.UTC(y, m, 0)); const d = last.getUTCDate(); return d - ((last.getUTCDay() - wd + 7) % 7); }
function holidaysOf(y) {
  const mem = ymd(y, 5, lastWeekday(y, 5, 1)), lab = ymd(y, 9, nthWeekday(y, 9, 1, 1)), tg = ymd(y, 11, nthWeekday(y, 11, 4, 4));
  return [
    { id: 'newyear', name: 'New Year\u2019s', days: [ymd(y - 1, 12, 30), ymd(y - 1, 12, 31), ymd(y, 1, 1), ymd(y, 1, 2)] },
    { id: 'memorial', name: 'Memorial Day', days: [-3, -2, -1, 0].map(n => addDays(mem, n)) },
    { id: 'july4', name: 'Fourth of July', days: [2, 3, 4, 5].map(d => ymd(y, 7, d)) },
    { id: 'labor', name: 'Labor Day', days: [-3, -2, -1, 0].map(n => addDays(lab, n)) },
    { id: 'thanksgiving', name: 'Thanksgiving', days: [-2, -1, 0, 2, 3].map(n => addDays(tg, n)) },
    { id: 'christmas', name: 'Christmas', days: [22, 23, 24, 25, 26, 27].map(d => ymd(y, 12, d)) },
    { id: 'newyear', name: 'New Year\u2019s', days: [ymd(y, 12, 30), ymd(y, 12, 31), ymd(y + 1, 1, 1), ymd(y + 1, 1, 2)] },
  ];
}
const todayET = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
// Travel days from today through 7 days out, plus the next holiday if none are close
function travelWindow(today = todayET()) {
  const y = +today.slice(0, 4), last = addDays(today, 7), days = [], seen = new Set();
  let next = null;
  for (const h of holidaysOf(y).concat(holidaysOf(y + 1))) {
    for (const d of h.days) {
      if (d >= today && d <= last && !seen.has(d)) { seen.add(d); days.push({ date: d, holiday: h.name, holidayId: h.id }); }
    }
    const start = h.days[0];
    if (start > today && (!next || start < next.firstDay)) next = { holiday: h.name, firstDay: start, opens: addDays(start, -7) };
  }
  days.sort((a, b) => a.date < b.date ? -1 : 1);
  days.forEach(d => { d.label = new Date(d.date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); });
  return { today, days, next };
}

// ── Geometry ────────────────────────────────────────────────────────────────
function loadLower48() {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'us-states.json'), 'utf8'));
  const states = [];
  for (const [st, polys] of Object.entries(raw)) {
    if (LOWER48_SKIP.has(st)) continue;
    // Each entry is either a ring of [lon,lat] points or a polygon (outer ring + holes)
    for (const e of polys) states.push({ st, rings: Array.isArray(e[0][0]) ? e : [e] });
  }
  return states;
}
function inRing(lat, lon, ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (((yi > lat) !== (yj > lat)) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
const onLand = (states, lat, lon) => states.some(s => inRing(lat, lon, s.rings[0]) && !s.rings.slice(1).some(h => inRing(lat, lon, h)));
function polyIn(poly, lat, lon) { return inRing(lat, lon, poly[0]) && !poly.slice(1).some(h => inRing(lat, lon, h)); }
// Outline for the browser: every state's outer ring, thinned to about 0.04°
function thinOutline(states) {
  return states.map(s => {
    const r = s.rings[0], out = [];
    let lx = 1e9, ly = 1e9;
    for (const [x, y] of r) { if (Math.abs(x - lx) + Math.abs(y - ly) >= 0.04) { out.push([+x.toFixed(3), +y.toFixed(3)]); lx = x; ly = y; } }
    return out.length >= 4 ? out : null;
  }).filter(Boolean);
}

// ── Scoring: 0–1 good, 1–2 fair, 2+ poor (continuous so the map can draw smooth edges) ──
const pw = (v, fair, poor) => !(v > 0) ? 0 : v < fair ? v / fair : v < poor ? 1 + (v - fair) / (poor - fair) : Math.min(3, 2 + (v - poor) / poor);
const SPC_RANK = { TSTM: 0, MRGL: 1, SLGT: 2, ENH: 3, MDT: 4, HIGH: 5 };
const SPC_SCORE = [0, 1.3, 2.1, 2.4, 2.7, 2.9];   // Marginal = fair; Slight or worse = poor (matches how travel maps treat a severe-weather day)

// One point, one travel day: hours 07–23 of the day and 00 of the next (Eastern)
function scoreDay(h, date, spcRank) {
  const next = addDays(date, 1);
  let snow = 0, snowMax = 0, liq = 0, liqMax = 0, gust = 0, frz = 0, drz = 0, ts = 0, hail = 0, fog = 0, n = 0;
  for (let i = 0; i < h.time.length; i++) {
    const t = h.time[i], d = t.slice(0, 10), hr = +t.slice(11, 13);
    if (!((d === date && hr >= 7) || (d === next && hr === 0))) continue;
    n++;
    const sn = h.snowfall[i] || 0, pr = h.precipitation[i] || 0, wc = h.weather_code[i], g = h.wind_gusts_10m[i] || 0, vis = h.visibility ? h.visibility[i] : null;
    const rain = Math.max(0, pr - sn / 10);           // snow is about 10:1, the rest fell as liquid
    snow += sn; snowMax = Math.max(snowMax, sn); liq += rain; liqMax = Math.max(liqMax, rain); gust = Math.max(gust, g);
    if (wc === 66 || wc === 67) frz++; else if (wc === 56 || wc === 57) drz++;
    if (wc >= 95) { ts++; if (wc === 96 || wc === 99) hail++; }
    if (vis != null && vis < 400) fog++;
  }
  if (n < 10) return null;                            // this day is past the end of the forecast
  const parts = [
    Math.max(pw(snow, 0.5, 2), pw(snowMax, 0.3, 0.75)),
    frz ? Math.min(3, 2.2 + 0.15 * frz) : drz ? 1.3 : 0,
    pw(gust, 45, 60),                                // GFS gusts run high: 45 mph for fair, 60 for poor
    Math.max(pw(liqMax, 0.25, 0.6), pw(liq, 0.75, 1.5)),
    hail ? 1.6 : ts ? 1.2 : 0,
    spcRank > 0 ? SPC_SCORE[spcRank] : 0,
    fog >= 5 ? 1.5 : fog >= 2 ? 1.2 : 0,
  ];
  const s = Math.max(...parts);
  // [score×10, snow×10 in, worst ice (2 freezing rain, 1 freezing drizzle), gust mph, rain×100 in, storms (2 hail), SPC rank, fog hours]
  return [Math.round(s * 10), Math.round(snow * 10), frz ? 2 : drz ? 1 : 0, Math.round(gust), Math.round(liq * 100), hail ? 2 : ts ? 1 : 0, spcRank, fog];
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function getJson(url, ms) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms || 45000);
  try {
    const r = await fetch(url, { headers: UA, signal: ac.signal });
    const txt = await r.text();
    let j; try { j = JSON.parse(txt); } catch (_) { throw new Error('HTTP ' + r.status); }
    if (j && j.error) throw new Error(j.reason || 'error');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return j;
  } finally { clearTimeout(t); }
}

// SPC Day 1–3 categorical outlooks → { 'YYYY-MM-DD': [features with rank] }
async function spcOutlooks() {
  const out = {};
  for (const day of [1, 2, 3]) {
    try {
      const j = await getJson(`https://www.spc.noaa.gov/products/outlook/day${day}otlk_cat.nolyr.geojson`, 20000);
      for (const f of j.features || []) {
        const p = f.properties || {}, rank = SPC_RANK[String(p.LABEL || '').toUpperCase()];
        if (!(rank > 0) || !f.geometry) continue;
        const v = String(p.VALID || p.VALID_ISO || ''), date = /^\d{8}/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : null;
        if (!date) continue;
        const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [];
        (out[date] = out[date] || []).push({ rank, polys });
      }
    } catch (e) { console.warn('[holiday-travel] SPC day', day + ':', e.message); }
  }
  return out;
}
function spcAt(spc, date, lat, lon) {
  let best = -1;
  for (const f of spc[date] || []) if (f.rank > best && f.polys.some(p => polyIn(p, lat, lon))) best = f.rank;
  return best;
}

module.exports = function holidayTravel(app, { rGet, rSet } = {}) {
  let STATES = [], CELLS = [], OUTLINE = [];
  try {
    STATES = loadLower48();
    // Grid points on land, plus a ring of neighbors offshore so the coastline edge has data on both sides
    const land = new Set();
    for (let a = 0; a < NLAT; a++) for (let o = 0; o < NLON; o++) if (onLand(STATES, LAT0 + a * STEP, LON0 + o * STEP)) land.add(a * NLON + o);
    const keep = new Set();
    for (const k of land) { const a = Math.floor(k / NLON), o = k % NLON; for (let da = -1; da <= 1; da++) for (let dO = -1; dO <= 1; dO++) { const A = a + da, O = o + dO; if (A >= 0 && A < NLAT && O >= 0 && O < NLON) keep.add(A * NLON + O); } }
    CELLS = [...keep].sort((x, y) => x - y);
    OUTLINE = thinOutline(STATES);
    console.log(`[holiday-travel] ${CELLS.length} grid points, ${OUTLINE.length} outline rings`);
  } catch (e) { console.error('[holiday-travel] geometry:', e.message); }

  let latest = null, busy = false, lastError = null, blockedUntil = 0;

  async function refresh() {
    if (busy || Date.now() < blockedUntil || !CELLS.length) return; busy = true;
    try {
      const win = travelWindow();
      if (!win.days.length) { latest = { active: false, next: win.next, updated: new Date().toISOString() }; return; }
      const spc = await spcOutlooks();
      const data = {}; win.days.forEach(d => { data[d.date] = new Array(CELLS.length).fill(null); });
      let useGfs = false;
      for (let i = 0; i < CELLS.length; i += 100) {
        const chunk = CELLS.slice(i, i + 100), pts = chunk.map(k => [LAT0 + Math.floor(k / NLON) * STEP, LON0 + (k % NLON) * STEP]);
        const q = '?latitude=' + pts.map(p => p[0].toFixed(2)).join(',') + '&longitude=' + pts.map(p => p[1].toFixed(2)).join(',')
          + '&precipitation_unit=inch&wind_speed_unit=mph&timezone=America%2FNew_York&forecast_days=9';
        // Euro first (no visibility in it, so fog drops out); GFS + HRRR if the Euro can't be had
        const url = useGfs ? 'https://api.open-meteo.com/v1/gfs' + q + '&hourly=precipitation,snowfall,weather_code,wind_gusts_10m,visibility'
          : 'https://api.open-meteo.com/v1/ecmwf' + q + '&hourly=precipitation,snowfall,weather_code,wind_gusts_10m';
        let arr = null;
        // Open-Meteo allows about 600 places a minute, so take it slowly (≈100 places every 15 s)
        for (let tries = 0; tries < 3 && !arr; tries++) {
          if (i || tries) await sleep(tries ? 65000 : 15000);
          try { const j = await getJson(url); arr = Array.isArray(j) ? j : [j]; }
          catch (e) {
            if (/minutely/i.test(e.message)) continue;                      // wait a minute and try again
            if (/limit/i.test(e.message)) { blockedUntil = Date.now() + 3600e3; throw e; }
            console.warn('[holiday-travel] chunk', i, e.message); break;
          }
        }
        if (!arr && !useGfs && !i) { useGfs = true; i -= 100; continue; }   // Euro unavailable: start over on the GFS
        if (!arr) continue;
        arr.forEach((r, k) => {
          const h = r && r.hourly; if (!h || !h.time) return;
          const [lat, lon] = pts[k];
          for (const d of win.days) data[d.date][i + k] = scoreDay(h, d.date, spcAt(spc, d.date, lat, lon));
        });
      }
      const days = win.days.filter(d => data[d.date].some(v => v));
      if (!days.length) throw new Error('no forecast data');
      const keep = {}; days.forEach(d => { keep[d.date] = data[d.date]; });
      latest = {
        active: true, today: win.today, days, next: win.next,
        window: '7 AM – 1 AM Eastern',
        grid: { lat0: LAT0, lon0: LON0, step: STEP, nlat: NLAT, nlon: NLON }, cells: CELLS, data: keep,
        fields: ['score10', 'snow10', 'ice', 'gust', 'rain100', 'storms', 'spc', 'fog'],
        spcDays: Object.keys(spc),
        outline: OUTLINE,
        model: useGfs ? 'gfs' : 'ecmwf',
        sources: [useGfs ? 'Snow, ice, wind, heavy rain, fog: NOAA GFS + HRRR via Open-Meteo' : 'Snow, ice, wind, heavy rain: ECMWF (the Euro) via Open-Meteo', 'Severe storms: NOAA Storm Prediction Center Day 1–3 outlooks'],
        updated: new Date().toISOString(),
      };
      lastError = null;
      if (rSet) try { await rSet(KEY, latest, 3 * 86400); } catch (_) {}
      console.log(`[holiday-travel] ${days.map(d => d.date).join(', ')} · SPC ${Object.keys(spc).join(', ') || 'none'}`);
    } catch (e) { lastError = e.message; console.warn('[holiday-travel]', e.message); }
    finally { busy = false; }
  }

  (async () => { if (rGet) try { const hit = await rGet(KEY); if (hit && hit.data) latest = hit; } catch (_) {} })();
  setTimeout(() => { if (travelWindow().days.length) refresh(); }, 40000);
  let lastRun = 0;
  setInterval(() => {
    const win = travelWindow();
    if (!win.days.length) { if (latest && latest.active) latest = { active: false, next: win.next, updated: new Date().toISOString() }; return; }
    // a new day starts the window, or 6 hours passed
    if (Date.now() - lastRun >= REFRESH_MS || (latest && latest.today !== win.today)) { lastRun = Date.now(); refresh(); }
  }, 5 * 60e3);

  app.get('/api/holiday-travel', (req, res) => {
    res.set('Cache-Control', 'public, max-age=900');
    const win = travelWindow();
    if (!win.days.length) return res.json({ active: false, next: win.next });
    if (!latest || !latest.active) {
      refresh();
      return res.status(503).json({ error: 'The travel forecast is being put together — try again in a couple of minutes.', status: lastError });
    }
    // Drop days that have already passed since the last refresh
    const days = latest.days.filter(d => d.date >= win.today);
    res.json({ ...latest, days });
  });
  return { refresh, _test: { travelWindow, holidaysOf, scoreDay, pw } };
};
