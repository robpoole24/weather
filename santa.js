// WeatherTV — Santa Tracker — updated 2026-12-21T10:30:00Z build.1798108200
//
// Radar layer (Seasonal ▸ Winter ▸ Santa Tracker). Santa follows Google Santa Tracker's
// route exactly, so our map and santatracker.google.com always agree.
//
// Google's tracker reads its route from Firebase Remote Config ("routeUrl"). For 2026 that is
//   https://firebasestorage.googleapis.com/v0/b/santa-api.appspot.com/o/route-2026-v2%2Fsanta_en.json?alt=media
// It is public (no key) but unofficial: set SANTA_ROUTE_URL to override if Google moves it.
// Each year we try route-<year>-v2, then -v3, -v1, so next December needs no code change.
//
//   GET /api/santa-route   { year, url, takeoff, landing, stops:[{id,city,region,lat,lng,arr,dep,presents}], updated }
//
// Pulled on the server only (never per viewer): every 6 h from Dec 15, every 15 min on
// Dec 24–25, kept in Redis so a restart on Christmas Eve still has the route.
// We use stop names, places, times and present counts only — none of Google's photos or art.

const KEY = 'wtv:santa:v1';
const UA = { 'User-Agent': 'WeatherTV/1.0 (+https://watchweathertv.com)' };
const BASE = 'https://firebasestorage.googleapis.com/v0/b/santa-api.appspot.com/o/';

async function getJson(url, ms) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms || 30000);
  try {
    const r = await fetch(url, { headers: UA, signal: ac.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

// md = month*100 + day in UTC (Christmas Eve's route runs 10:00 UTC Dec 24 → 11:00 UTC Dec 25)
const mdNow = () => { const d = new Date(); return (d.getUTCMonth() + 1) * 100 + d.getUTCDate(); };
const inSeason = () => { const md = mdNow(); return md >= 1215 && md <= 1227; };
const busyDays = () => { const md = mdNow(); return md >= 1223 && md <= 1225; };

function candidates(year) {
  if (process.env.SANTA_ROUTE_URL) return [process.env.SANTA_ROUTE_URL];
  return ['v2', 'v3', 'v1'].map(v => `${BASE}route-${year}-${v}%2Fsanta_en.json?alt=media`);
}

function slim(json, year, url) {
  const d = Array.isArray(json && json.destinations) ? json.destinations : [];
  const stops = d.filter(s => s && s.location && Number.isFinite(+s.location.lat) && Number.isFinite(+s.location.lng)
      && Number.isFinite(+s.arrival) && Number.isFinite(+s.departure))
    .map(s => ({ id: String(s.id || ''), city: String(s.city || ''), region: String(s.region || ''),
      lat: +s.location.lat, lng: +s.location.lng, arr: +s.arrival, dep: +s.departure, presents: +s.presentsDelivered || 0 }))
    .sort((a, b) => a.arr - b.arr);
  if (stops.length < 50) throw new Error('route has only ' + stops.length + ' stops');
  const takeoff = stops[0].dep, last = stops[stops.length - 1];
  // The route must be for this Christmas Eve, or we'd fly last year's sleigh at the wrong time
  if (new Date(takeoff).getUTCFullYear() !== year || new Date(takeoff).getUTCMonth() !== 11) throw new Error('route is not for ' + year);
  // Google parks the landing stop's departure far in the future; Santa is home at its arrival
  return { year, url, takeoff, landing: last.arr, stops, count: stops.length,
    source: 'Route: Google Santa Tracker (santatracker.google.com)', updated: new Date().toISOString() };
}

module.exports = function santa(app, { rGet, rSet } = {}) {
  let latest = null, busy = false, lastError = null;

  async function refresh() {
    if (busy) return; busy = true;
    try {
      const year = new Date().getUTCFullYear();
      let got = null, errs = [];
      for (const url of candidates(year)) {
        try { got = slim(await getJson(url), year, url.replace(/\?.*$/, '')); break; }
        catch (e) { errs.push(e.message); }
      }
      if (!got) throw new Error(errs.join(' / '));
      latest = got; lastError = null;
      if (rSet) try { await rSet(KEY, latest, 20 * 86400); } catch (_) {}
      console.log(`[santa] ${got.count} stops · takeoff ${new Date(got.takeoff).toISOString()} · ${got.url}`);
    } catch (e) { lastError = e.message; console.warn('[santa]', e.message); }
    finally { busy = false; }
  }

  (async () => { if (rGet) try { const hit = await rGet(KEY); if (hit && hit.stops) latest = hit; } catch (_) {} })();
  setTimeout(() => { if (inSeason()) refresh(); }, 25000);
  let last = 0;
  setInterval(() => {
    if (!inSeason()) return;
    const every = busyDays() ? 15 * 60e3 : 6 * 3600e3;
    if (Date.now() - last >= every) { last = Date.now(); refresh(); }
  }, 60e3);

  app.get('/api/santa-route', (req, res) => {
    res.set('Cache-Control', 'public, max-age=600');
    if (!latest) {
      if (inSeason()) refresh();
      return res.status(503).json({ error: 'Santa\u2019s route isn\u2019t ready yet — try again in a minute.', status: lastError });
    }
    res.json(latest);
  });
  return { refresh, _test: { slim } };
};
