// WeatherTV — Channel Check — updated 2026-12-01T23:59:00Z build.1796169600
//
// YouTube never tells us when a channel is deleted: WebSub only pushes new or
// changed videos, and a deleted channel simply goes quiet. So once a day the
// server asks YouTube about every channel WeatherTV carries (channels.list, 50
// channels per call, 1 quota unit each — about 10 units a day).
//
// A channel YouTube no longer returns is only pulled after it's been missing on
// two checks at least 20 hours apart AND its public video feed also answers
// "not found", so a YouTube hiccup can never take a channel off the guide.
//
// Pulling a channel doesn't delete it: it's switched off (enabled: false) with
// the date and the reason, listed in the report, and can be put back with one
// click. If an email address is set up for the monitor (RESEND_API_KEY and
// MONITOR_EMAIL_TO in Railway), you also get an email.
//
//   GET  /api/admin/channel-health           last check, channels waiting on a second check, report
//   POST /api/admin/channel-health/run       check now
//   POST /api/admin/channel-health/restore   { id } put a pulled channel back

const STATE_KEY = 'wt:chhealth:v1';
const DAY_MS = 24 * 3600 * 1000;
const CONFIRM_GAP_MS = 20 * 3600 * 1000;
const UC = /^UC[\w-]{22}$/;
const REASON = 'The channel no longer exists on YouTube (deleted by its owner, or removed by YouTube)';

module.exports = function channelHealth(app, { loadData, saveData, ytFetch, getApiKey, logEvent, rGet, rSet }) {
  let state = { lastRun: null, lastResult: null, misses: {} };   // misses: { id: { name, first, last, count } }
  let busy = false;

  const load = async () => { try { const s = await rGet(STATE_KEY); if (s && s.misses) state = s; } catch (_) {} };
  const save = () => { try { rSet(STATE_KEY, state, 90 * 86400); } catch (_) {} };
  const log = (severity, message, ch) => { try { logEvent({ type: 'channel-check', severity, source: 'channel-check', channelId: ch && ch.id, channelName: ch && ch.name, message }); } catch (_) {} };

  // Every carried YouTube channel: id → { id, name, groups[] }
  function carried() {
    const data = loadData() || {}, out = new Map();
    (data.groups || []).forEach(g => (g.channels || []).forEach(ch => {
      if (!ch || !UC.test(ch.id || '') || ch.enabled === false) return;
      const e = out.get(ch.id) || { id: ch.id, name: ch.name || ch.id, groups: [] };
      e.groups.push(g.label || g.id); out.set(ch.id, e);
    }));
    return out;
  }
  // The channel's public feed: 404 means YouTube has no such channel
  async function feedGone(id) {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
    try {
      const r = await fetch('https://www.youtube.com/feeds/videos.xml?channel_id=' + id, { signal: ac.signal, headers: { 'User-Agent': 'WeatherTV/1.0 (+https://watchweathertv.com)' } });
      return r.status === 404;
    } catch (_) { return false; }                          // can't tell: don't pull
    finally { clearTimeout(t); }
  }
  async function email(subject, text) {
    const key = process.env.RESEND_API_KEY, to = process.env.MONITOR_EMAIL_TO;
    if (!key || !to) return;
    try {
      await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: process.env.MONITOR_EMAIL_FROM || 'monitor@watchweathertv.com', to: [to], subject, text }) });
    } catch (_) {}
  }
  // Switch the channel off everywhere it appears and add it to the report
  function pull(entry) {
    const data = loadData(); const at = new Date().toISOString();
    let n = 0;
    (data.groups || []).forEach(g => (g.channels || []).forEach(ch => {
      if (ch.id !== entry.id || ch.enabled === false) return;
      ch.enabled = false; ch.pulled = { at, reason: REASON }; n++;
    }));
    if (!n) return false;
    data.channelReport = data.channelReport || [];
    data.channelReport.unshift({ id: entry.id, name: entry.name, groups: entry.groups, at, reason: REASON, action: 'pulled' });
    data.channelReport = data.channelReport.slice(0, 300);
    saveData(data);
    log('warn', 'Pulled from WeatherTV: ' + REASON, entry);
    return true;
  }

  async function run(why) {
    if (busy) return { busy: true }; busy = true;
    const started = Date.now();
    try {
      const key = getApiKey();
      if (!key) throw new Error('No YouTube API key');
      const list = carried(), ids = [...list.keys()], found = new Set();
      for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50);
        const j = await ytFetch('https://www.googleapis.com/youtube/v3/channels?part=id&maxResults=50&id=' + batch.join(',') + '&key=' + encodeURIComponent(key));
        // Any error (quota, network): stop and change nothing
        if (!j || j.error) throw new Error('YouTube: ' + ((j && j.error && j.error.message) || 'no answer'));
        (j.items || []).forEach(it => found.add(it.id));
      }
      const now = Date.now(), pulled = [], waiting = [];
      // Back on YouTube (or no longer carried): forget the earlier miss
      Object.keys(state.misses).forEach(id => { if (found.has(id) || !list.has(id)) delete state.misses[id]; });
      for (const id of ids) {
        if (found.has(id)) continue;
        const e = list.get(id);
        const m = state.misses[id] || { name: e.name, first: now, count: 0 };
        m.count++; m.last = now; m.name = e.name; state.misses[id] = m;
        if (m.count >= 2 && now - m.first >= CONFIRM_GAP_MS && await feedGone(id)) {
          if (pull(e)) pulled.push(e);
          delete state.misses[id];
        } else waiting.push({ id, name: e.name, firstMissed: new Date(m.first).toISOString(), checks: m.count });
      }
      state.lastRun = new Date(now).toISOString();
      state.lastResult = { ok: true, why, checked: ids.length, pulled: pulled.map(p => ({ id: p.id, name: p.name })), waiting, ms: now - started };
      if (pulled.length) {
        await email(`WeatherTV: ${pulled.length} channel${pulled.length > 1 ? 's' : ''} pulled from the guide`,
          `The daily Channel Check took these channels off WeatherTV because they no longer exist on YouTube (deleted by the owner, or removed by YouTube):\n\n`
          + pulled.map(p => `• ${p.name} (${p.groups.join(', ')})\n  https://www.youtube.com/channel/${p.id}`).join('\n')
          + `\n\nThey're switched off, not deleted. To put one back: Admin → Channel Check → Restore.`);
      }
      console.log(`[channel-check] ${ids.length} checked · ${pulled.length} pulled · ${waiting.length} waiting on a second check`);
    } catch (e) {
      state.lastRun = new Date().toISOString();
      state.lastResult = { ok: false, why, error: e.message };
      log('error', 'Channel Check stopped without changing anything: ' + e.message);
    } finally { busy = false; save(); }
    return state.lastResult;
  }

  app.get('/api/admin/channel-health', (req, res) => {
    const data = loadData() || {};
    res.json({ lastRun: state.lastRun, lastResult: state.lastResult, busy,
      waiting: Object.entries(state.misses).map(([id, m]) => ({ id, name: m.name, firstMissed: new Date(m.first).toISOString(), checks: m.count })),
      report: data.channelReport || [] });
  });
  app.post('/api/admin/channel-health/run', async (req, res) => res.json(await run('manual')));
  app.post('/api/admin/channel-health/restore', (req, res) => {
    const id = String((req.body && req.body.id) || '');
    if (!UC.test(id)) return res.status(400).json({ error: 'Bad channel id' });
    const data = loadData(); let n = 0, name = id;
    (data.groups || []).forEach(g => (g.channels || []).forEach(ch => {
      if (ch.id === id && ch.pulled) { ch.enabled = true; delete ch.pulled; n++; name = ch.name || id; }
    }));
    if (!n) return res.status(404).json({ error: 'That channel isn\'t pulled' });
    data.channelReport = data.channelReport || [];
    data.channelReport.unshift({ id, name, at: new Date().toISOString(), reason: 'Put back by hand in Admin', action: 'restored' });
    delete state.misses[id]; save();
    saveData(data);
    log('info', 'Put back on WeatherTV by hand', { id, name });
    res.json({ ok: true, restored: n });
  });

  load().then(() => {
    // First check 10 minutes after start (unless one ran in the last day), then daily
    const last = state.lastRun ? Date.parse(state.lastRun) : 0;
    const wait = Math.max(10 * 60 * 1000, last + DAY_MS - Date.now());
    setTimeout(() => { run('daily'); setInterval(() => run('daily'), DAY_MS); }, wait);
  });
  return { run };
};
