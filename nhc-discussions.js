// WeatherTV — NHC forecaster discussions — updated 2026-12-10T08:00:00Z build.1796889600
//
// The text the hurricane forecasters write, for the radar's Tropical layer:
//   • Tropical Weather Discussions for each ocean basin (api.weather.gov, product TWD):
//       Atlantic (AXNT20 KNHC), Eastern Pacific (AXPZ20 KNHC), Western Pacific (AXPQ20, NWS Guam)
//     NHC pauses the Atlantic and Eastern Pacific ones in the off-season (PNS 26-78:
//     from Dec 1); Guam writes one all year. A basin with nothing recent says so.
//   • The Forecast Discussion for every active named storm (NHC CurrentStorms.json →
//     each storm's forecastDiscussion page).
//
//   GET /api/nhc-discussions   { basins:[{id,name,issued,paused,text}], storms:{NAME:{id,name,adv,issued,text}}, updated }
//
// Cached 30 minutes; the last good copy is served if NOAA is slow.

const UA = { 'User-Agent': 'WeatherTV/1.0 (+https://watchweathertv.com)', Accept: 'application/ld+json' };
const TTL = 30 * 60 * 1000;
const STALE_H = 36;                    // nothing newer than this: the basin is paused
const BASINS = [
  { id: 'atl', name: 'Atlantic', wmo: 'AXNT20' },
  { id: 'epac', name: 'Eastern Pacific', wmo: 'AXPZ20' },
  { id: 'wpac', name: 'Western Pacific (NWS Guam)', wmo: 'AXPQ20' },
];

async function get(url, json, ms) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms || 20000);
  try {
    const r = await fetch(url, { headers: UA, signal: ac.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return json ? r.json() : r.text();
  } finally { clearTimeout(t); }
}
// Product text minus the teletype header number and the $$ signature block
const tidy = (t) => String(t || '').replace(/\r/g, '').replace(/^\s*\d{3}\s*\n/, '').replace(/^(ZCZC|TTAA00)[^\n]*\n/gm, '').replace(/^[A-Z]{4}\d{2} [A-Z]{4} \d{6}[^\n]*\n(TWD\w*|TCD\w*)?[ \t]*\n?/, '').replace(/\n\s*NNNN\s*$/, '').replace(/\n\$\$\s*\n?/, '\n').trim();
const unhtml = (s) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');

module.exports = function nhcDiscussions(app) {
  let cache = null, at = 0, busy = null;

  async function build() {
    const out = { basins: [], storms: {}, updated: new Date().toISOString() };
    let list = [];
    try { list = (await get('https://api.weather.gov/products/types/TWD', true))['@graph'] || []; } catch (e) { console.warn('[nhc-disc] TWD list:', e.message); }
    for (const b of BASINS) {
      const hit = list.find(p => (p.wmoCollectiveId || '').toUpperCase() === b.wmo);
      const row = { id: b.id, name: b.name, issued: hit ? hit.issuanceTime : null, paused: true, text: null };
      if (hit && Date.now() - Date.parse(hit.issuanceTime) < STALE_H * 3600 * 1000) {
        try { row.text = tidy((await get(hit['@id'], true)).productText); row.paused = !row.text; } catch (e) { console.warn('[nhc-disc]', b.id, e.message); }
      }
      out.basins.push(row);
    }
    try {
      const cs = await get('https://www.nhc.noaa.gov/CurrentStorms.json', true);
      for (const s of (cs.activeStorms || [])) {
        const fd = s.forecastDiscussion || {};
        if (!fd.url) continue;
        try {
          const html = await get(fd.url, false);
          const pre = /<pre[^>]*>([\s\S]*?)<\/pre>/i.exec(html);
          const text = pre ? tidy(unhtml(pre[1])) : null;
          if (text) out.storms[String(s.name || s.id).toUpperCase()] = { id: s.id, name: s.name, adv: fd.advNum || null, issued: fd.issuance || null, text };
        } catch (e) { console.warn('[nhc-disc] storm', s.id, e.message); }
      }
    } catch (e) { console.warn('[nhc-disc] CurrentStorms:', e.message); }
    return out;
  }

  app.get('/api/nhc-discussions', async (req, res) => {
    try {
      if (!cache || Date.now() - at > TTL) {
        busy = busy || build().then(d => { cache = d; at = Date.now(); }).finally(() => { busy = null; });
        if (!cache) await busy;
      }
      res.set('Cache-Control', 'public, max-age=600');
      res.json(cache);
    } catch (e) { res.status(502).json({ error: 'NHC discussions unavailable right now' }); }
  });
};
