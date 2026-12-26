// A .faithservice file: one service with everything it needs, for moving
// between computers. It is a normal ZIP holding manifest.json and media/.
//
// Opening one never overwrites songs or media already here. Files are treated
// as untrusted: only listed names, sizes and checksums are accepted.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const yazl = require('yazl');
const yauzl = require('yauzl');
const { uniqueName } = require('./storage');

const FORMAT = 'faithscreens-service';
const VERSION = 1;
const MAX_MANIFEST = 50 * 1024 * 1024;
const MAX_FILES = 20000;
const MEDIA_EXT = /\.(png|jpe?g|gif|webp|svg|mp4|m4v|mov|webm)$/i;

const relOf = (url) => {
  if (typeof url !== 'string' || !url.startsWith('wtmedia://')) return null;
  try { return decodeURIComponent(url.slice(10)).replace(/^\/+/, ''); } catch { return null; }
};
const urlOf = (rel) => 'wtmedia://' + rel.split('/').map(encodeURIComponent).join('/');
const clone = (x) => JSON.parse(JSON.stringify(x));

// Visit every media address in a service and its songs; fn may return a new one.
function mapUrls(service, songs, fn) {
  const swap = (o, k) => { const v = fn(o[k]); if (v !== undefined) o[k] = v; };
  for (const it of service.items) {
    if (it.url) swap(it, 'url');
    if (Array.isArray(it.pages)) it.pages.forEach((_, i) => swap(it.pages, i));
  }
  for (const s of songs) {
    if (s.background && s.background.url) swap(s.background, 'url');
    if (s.notation) for (const k of Object.keys(s.notation)) swap(s.notation, k);
  }
}

async function hashFile(file) {
  const h = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

async function exportService({ service, library, mediaDir, out, appVersion }) {
  const svc = clone(service);
  const ids = new Set(svc.items.filter(i => i.type === 'song').map(i => i.songId));
  const songs = clone(library.songs.filter(s => ids.has(s.id)));
  const missing = svc.items.filter(i => i.type === 'song' && !songs.some(s => s.id === i.songId)).map(i => i.title || 'Song');
  // A path on this computer means nothing on another one.
  for (const it of svc.items) if (it.source && it.source.kind === 'file') delete it.source;

  const rels = new Set();
  mapUrls(svc, songs, (u) => { const r = relOf(u); if (r) rels.add(r); });
  const files = [];
  for (const rel of rels) {
    const full = path.resolve(mediaDir, rel);
    const stat = full.startsWith(path.resolve(mediaDir) + path.sep) && await fs.promises.stat(full).catch(() => null);
    if (!stat || !stat.isFile()) { missing.push(path.basename(rel)); continue; }
    files.push({ path: rel.split(path.sep).join('/'), size: stat.size, sha256: await hashFile(full) });
  }
  const manifest = { format: FORMAT, version: VERSION, app: appVersion || '', exportedAt: new Date().toISOString(), service: svc, songs, files };

  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from(JSON.stringify(manifest)), 'manifest.json');
  // Photos and videos are already compressed.
  for (const f of files) zip.addFile(path.join(mediaDir, f.path), 'media/' + f.path, { compress: false });
  zip.end();
  const tmp = out + '.partial';
  try {
    await pipeline(zip.outputStream, fs.createWriteStream(tmp));
    await fs.promises.rename(tmp, out);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true });
    throw err;
  }
  return { songs: songs.length, files: files.length, missing };
}

function openZip(file) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err) return reject(new Error('This is not a FaithScreens service file.'));
      if (zip.entryCount > MAX_FILES) { zip.close(); return reject(new Error('This file has too many parts to open.')); }
      const entries = new Map();
      zip.on('entry', (e) => { entries.set(e.fileName, e); zip.readEntry(); });
      zip.on('error', (e) => { zip.close(); reject(new Error('This file is damaged: ' + e.message)); });
      zip.on('end', () => resolve({ zip, entries }));
      zip.readEntry();
    });
  });
}
const streamOf = (zip, entry) => new Promise((res, rej) => zip.openReadStream(entry, (e, s) => e ? rej(e) : res(s)));

const str = (v) => typeof v === 'string';
function checkManifest(m) {
  const bad = (why) => { throw new Error('This service file cannot be used: ' + why + '.'); };
  if (!m || m.format !== FORMAT) bad('it was not made by FaithScreens');
  if (!(m.version <= VERSION)) bad('it was made by a newer FaithScreens. Update this computer first');
  const s = m.service;
  if (!s || !str(s.id) || !str(s.name) || !Array.isArray(s.items)) bad('the service is incomplete');
  const types = ['song', 'scripture', 'media', 'slides', 'text'];
  for (const it of s.items) {
    if (!it || !str(it.id) || !types.includes(it.type)) bad('it has an unknown item');
    if (it.type === 'song' && !str(it.songId)) bad('a song is incomplete');
    if (it.type === 'scripture' && !str(it.ref)) bad('a Bible passage is incomplete');
    if (it.type === 'media' && (!str(it.name) || !str(it.url))) bad('a media item is incomplete');
    if (it.type === 'slides' && !(Array.isArray(it.pages) && it.pages.every(str) && str(it.name))) bad('a slide deck is incomplete');
  }
  if (!Array.isArray(m.songs)) bad('the songs are missing');
  for (const x of m.songs) {
    if (!x || !str(x.id) || !str(x.title) || !Array.isArray(x.sections) ||
      !x.sections.every(c => c && str(c.label) && Array.isArray(c.lines) && c.lines.every(str))) bad('a song is incomplete');
  }
  if (!Array.isArray(m.files) || m.files.length > MAX_FILES) bad('the media list is missing');
  const seen = new Set();
  for (const f of m.files) {
    const parts = f && str(f.path) ? f.path.split('/') : [''];
    if (parts.length > 4 || parts.some(p => !p || p.startsWith('.') || /[\\:*?"<>|\x00-\x1f]/.test(p)) || !MEDIA_EXT.test(f.path)) bad('it has a file with an unsafe name');
    if (seen.has(f.path.toLowerCase())) bad('it lists the same file twice');
    seen.add(f.path.toLowerCase());
    if (!Number.isSafeInteger(f.size) || f.size < 0 || !/^[0-9a-f]{64}$/.test(f.sha256)) bad('the media list is damaged');
  }
  return m;
}

async function readManifest(zip, entries) {
  const e = entries.get('manifest.json');
  if (!e) throw new Error('This is not a FaithScreens service file.');
  if (e.uncompressedSize > MAX_MANIFEST) throw new Error('This service file is too large to open.');
  const chunks = [];
  for await (const c of await streamOf(zip, e)) chunks.push(c);
  let m;
  try { m = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('This service file is damaged.'); }
  return checkManifest(m);
}

// What is inside, without changing anything.
async function inspect(file) {
  const { zip, entries } = await openZip(file);
  try {
    const m = await readManifest(zip, entries);
    return { id: m.service.id, name: m.service.name, items: m.service.items.length, songs: m.songs.length, files: m.files.length, bytes: m.files.reduce((a, f) => a + f.size, 0) };
  } finally { zip.close(); }
}

const lyricsOf = (s) => JSON.stringify(s.sections.map(x => [x.label, x.lines]));

// mode: 'replace' swaps the service with the same id; 'both' adds a copy.
async function importService({ file, mode, store, newId }) {
  const mediaDir = store.dir('media');
  const staging = fs.mkdtempSync(path.join(store.dir('incoming'), 'svc-'));
  const { zip, entries } = await openZip(file);
  const added = []; // media put in place, taken back out if anything fails
  try {
    const m = await readManifest(zip, entries);

    // 1. Unpack and verify every file before touching the library.
    for (let i = 0; i < m.files.length; i++) {
      const f = m.files[i];
      const e = entries.get('media/' + f.path);
      if (!e || e.uncompressedSize !== f.size) throw new Error('This service file is incomplete (' + path.basename(f.path) + ').');
      const h = crypto.createHash('sha256');
      const tee = new Transform({ transform(c, _, cb) { h.update(c); cb(null, c); } });
      f.staged = path.join(staging, String(i));
      await pipeline(await streamOf(zip, e), tee, fs.createWriteStream(f.staged));
      if (h.digest('hex') !== f.sha256) throw new Error('This service file is damaged (' + path.basename(f.path) + ').');
    }

    // 2. Put media in place. Identical files are reused; a different file
    //    with the same name gets a new name.
    const moved = new Map();
    const folders = new Map();
    const groups = new Map();
    for (const f of m.files) {
      const dir = path.posix.dirname(f.path);
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push(f);
    }
    for (const [dir, list] of groups) {
      const same = async (f) => {
        const at = path.join(mediaDir, f.path);
        const st = await fs.promises.stat(at).catch(() => null);
        return !!st && st.isFile() && st.size === f.size && await hashFile(at) === f.sha256;
      };
      let target = dir;
      if (dir !== '.') {
        let clash = false;
        for (const f of list) if (fs.existsSync(path.join(mediaDir, f.path)) && !await same(f)) clash = true;
        if (clash) target = path.posix.join(path.posix.dirname(dir), uniqueName(path.join(mediaDir, path.dirname(dir)), path.posix.basename(dir)));
        folders.set(dir, target);
        fs.mkdirSync(path.join(mediaDir, target), { recursive: true });
      }
      for (const f of list) {
        if (target === dir && await same(f)) { moved.set(f.path, f.path); continue; }
        const name = uniqueName(path.join(mediaDir, target), path.posix.basename(f.path));
        const rel = target === '.' ? name : target + '/' + name;
        fs.renameSync(f.staged, path.join(mediaDir, rel));
        added.push(path.join(mediaDir, rel));
        moved.set(f.path, rel);
      }
    }
    const svc = m.service;
    mapUrls(svc, m.songs, (u) => {
      const r = relOf(u);
      // Anything not included in the file (or not a media address) is dropped.
      return r && moved.has(r) ? urlOf(moved.get(r)) : '';
    });
    for (const it of svc.items) {
      if (it.type === 'slides') {
        it.pages = it.pages.filter(Boolean);
        if (it.folder && folders.has(it.folder)) it.folder = folders.get(it.folder);
        else if (!folders.has(it.folder)) delete it.folder;
        if (it.source && !(it.source.kind === 'google' && /^https:\/\/docs\.google\.com\//.test(it.source.url))) delete it.source;
      }
      if (it.type === 'media' && it.url) it.name = path.basename(relOf(it.url));
    }
    for (const s of m.songs) {
      if (s.background && s.background.type !== 'color') {
        if (s.background.url) s.background.value = path.basename(relOf(s.background.url)); else delete s.background;
      }
      if (s.notation) for (const k of Object.keys(s.notation)) if (!s.notation[k]) delete s.notation[k];
    }

    // 3. Songs: reuse the same song, otherwise add it. Never overwrite one.
    const lib = store.read('library.json', { songs: [] });
    const songIds = new Map();
    let songsAdded = 0, songsReused = 0;
    for (const s of m.songs) {
      const twin = lib.songs.find(x => x.id === s.id && lyricsOf(x) === lyricsOf(s)) ||
        lib.songs.find(x => x.title.toLowerCase() === s.title.toLowerCase() && lyricsOf(x) === lyricsOf(s));
      if (twin) { songIds.set(s.id, twin.id); songsReused++; continue; }
      const old = s.id;
      if (lib.songs.some(x => x.id === s.id)) s.id = newId('song');
      if (lib.songs.some(x => x.title.toLowerCase() === s.title.toLowerCase())) s.title += ' (from ' + svc.name + ')';
      songIds.set(old, s.id);
      lib.songs.push(s);
      songsAdded++;
    }
    for (const it of svc.items) if (it.type === 'song' && songIds.has(it.songId)) it.songId = songIds.get(it.songId);

    // 4. Save. A backup first, so the whole import can be undone.
    store.backup('before-import');
    const doc = store.read('services.json', { services: [] });
    const at = doc.services.findIndex(s => s.id === svc.id);
    if (at >= 0 && mode === 'replace') doc.services[at] = svc;
    else {
      if (at >= 0) { svc.id = newId('svc'); svc.name += ' (imported)'; }
      doc.services.push(svc);
    }
    lib.songs.sort((a, b) => a.title.localeCompare(b.title));
    if (songsAdded) store.write('library.json', lib);
    store.write('services.json', doc);
    added.length = 0;
    return { serviceId: svc.id, name: svc.name, songsAdded, songsReused, files: m.files.length };
  } catch (err) {
    for (const f of added) fs.rmSync(f, { force: true });
    throw err;
  } finally {
    zip.close();
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = { exportService, importService, inspect, checkManifest };
