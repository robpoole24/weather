// ── 🎬 Hidden Places media (photos + music for each spot) ──
// Admin ▸ Hidden Places sets a photo and a song for each spot on the radar's Hidden Places layer.
//  • Photos are dropped into Admin, shrunk in the browser, and kept in Redis (Railway's disk is wiped on
//    every deploy, so a file written there would vanish). Served at /api/hidden-places/photo/<id>?v=<version>.
//  • Songs are MP3s you push to public/weatherstar/music/hidden-places/; Admin just names which file goes
//    with which spot. The WeatherStar playlist never reads that folder, so these never play there.
const fs = require('fs');
const path = require('path');

const KEY = 'wtv:hp:media:v1';                    // { [placeId]: { photo: version|null, music: 'file.mp3'|null } }
const PHOTO_KEY = (id) => 'wtv:hp:photo:v1:' + id; // { type, b64 }
const MUSIC_DIR = path.join(__dirname, 'public', 'weatherstar', 'music', 'hidden-places');
const MUSIC_URL = 'weatherstar/music/hidden-places/';
const ID_RE = /^[a-z0-9-]{2,48}$/;

module.exports = function hiddenPlacesMedia(app, { rGet, rSet } = {}) {
  let media = {}, loaded = false;
  const load = async () => { if (loaded) return; try { media = (rGet && await rGet(KEY)) || {}; } catch (_) {} loaded = true; };
  const save = async () => { if (rSet) await rSet(KEY, media); };
  const musicFiles = () => { try { return fs.readdirSync(MUSIC_DIR).filter(f => /\.(mp3|m4a|ogg|wav)$/i.test(f)).sort(); } catch (_) { return []; } };
  const photos = {}; // memory copy so each photo is read from Redis once per deploy

  // What the radar needs: which spots have a photo (and its version) and the URL of each spot's song
  app.get('/api/hidden-places/media', async (req, res) => {
    await load();
    const have = new Set(musicFiles()), out = {};
    for (const [id, m] of Object.entries(media)) {
      const o = {};
      if (m.photo) o.photo = `/api/hidden-places/photo/${id}?v=${m.photo}`;
      if (m.music && have.has(m.music)) o.music = MUSIC_URL + encodeURIComponent(m.music);
      if (o.photo || o.music) out[id] = o;
    }
    res.set('Cache-Control', 'public, max-age=120');
    res.json({ places: out });
  });

  app.get('/api/hidden-places/photo/:id', async (req, res) => {
    const id = req.params.id; if (!ID_RE.test(id)) return res.status(404).end();
    let p = photos[id];
    if (!p && rGet) { try { p = await rGet(PHOTO_KEY(id)); } catch (_) {} if (p) photos[id] = p; }
    if (!p) return res.status(404).end();
    res.set('Content-Type', p.type);
    res.set('Cache-Control', 'public, max-age=31536000, immutable'); // the ?v= changes whenever the photo does
    res.send(Buffer.from(p.b64, 'base64'));
  });

  // Admin: everything set so far, plus the songs found in the folder
  app.get('/api/admin/hidden-places', async (req, res) => {
    await load();
    res.set('Cache-Control', 'no-store');
    res.json({ media, musicFiles: musicFiles(), musicFolder: 'public/weatherstar/music/hidden-places/', redis: !!rSet });
  });

  app.put('/api/admin/hidden-places/:id/music', async (req, res) => {
    const id = req.params.id; if (!ID_RE.test(id)) return res.status(400).json({ error: 'Bad spot id' });
    await load();
    const file = String((req.body && req.body.music) || '').trim();
    if (file && (file.includes('/') || file.includes('\\') || file.length > 120)) return res.status(400).json({ error: 'Just the file name, please — no folders' });
    media[id] = Object.assign({}, media[id], { music: file || null });
    await save();
    res.json({ ok: true, found: !file || musicFiles().includes(file) });
  });

  app.post('/api/admin/hidden-places/:id/photo', async (req, res) => {
    const id = req.params.id; if (!ID_RE.test(id)) return res.status(400).json({ error: 'Bad spot id' });
    if (!rSet) return res.status(503).json({ error: 'Redis isn\u2019t connected, so a photo wouldn\u2019t survive the next deploy' });
    const m = String((req.body && req.body.dataUrl) || '').match(/^data:(image\/(?:webp|jpeg|png));base64,(.+)$/);
    if (!m) return res.status(400).json({ error: 'Send a WebP, JPEG or PNG image' });
    if (m[2].length > 2.2 * 1024 * 1024) return res.status(400).json({ error: 'Image too large (1.5 MB max after shrinking)' });
    await load();
    const p = { type: m[1], b64: m[2] };
    await rSet(PHOTO_KEY(id), p);
    photos[id] = p;
    media[id] = Object.assign({}, media[id], { photo: Date.now().toString(36) });
    await save();
    res.json({ ok: true, url: `/api/hidden-places/photo/${id}?v=${media[id].photo}` });
  });

  app.delete('/api/admin/hidden-places/:id/photo', async (req, res) => {
    const id = req.params.id; if (!ID_RE.test(id)) return res.status(400).json({ error: 'Bad spot id' });
    await load();
    if (media[id]) media[id].photo = null;
    delete photos[id];
    if (rSet) await rSet(PHOTO_KEY(id), null);
    await save();
    res.json({ ok: true });
  });
};
