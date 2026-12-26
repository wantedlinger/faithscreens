// A .faithservice file: one service with everything it needs, for moving
// between computers. It is a normal ZIP holding manifest.json and media/.
//
// Opening one never overwrites songs or media already here. Files are treated
// as untrusted: only listed names, sizes and checksums are accepted. The rules
// live in src/shared/service-format.js, which the browser planner also uses.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const yazl = require('yazl');
const yauzl = require('yauzl');
const format = require('../shared/service-format');

async function hashFile(file) {
  const h = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

async function exportService({ service, library, mediaDir, out, appVersion }) {
  const { service: svc, songs, rels, missing } = format.collect(service, library);
  const files = [];
  for (const rel of rels) {
    const full = path.resolve(mediaDir, rel);
    const stat = full.startsWith(path.resolve(mediaDir) + path.sep) && await fs.promises.stat(full).catch(() => null);
    if (!stat || !stat.isFile()) { missing.push(format.baseOf(rel)); continue; }
    files.push({ path: rel, size: stat.size, sha256: await hashFile(full) });
  }

  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from(JSON.stringify(format.buildManifest({ service: svc, songs, files, app: appVersion }))), 'manifest.json');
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
      if (zip.entryCount > format.MAX_FILES) { zip.close(); return reject(new Error('This file has too many parts to open.')); }
      const entries = new Map();
      zip.on('entry', (e) => { entries.set(e.fileName, e); zip.readEntry(); });
      zip.on('error', (e) => { zip.close(); reject(new Error('This file is damaged: ' + e.message)); });
      zip.on('end', () => resolve({ zip, entries }));
      zip.readEntry();
    });
  });
}
const streamOf = (zip, entry) => new Promise((res, rej) => zip.openReadStream(entry, (e, s) => e ? rej(e) : res(s)));

async function readManifest(zip, entries) {
  const e = entries.get('manifest.json');
  if (!e) throw new Error('This is not a FaithScreens service file.');
  if (e.uncompressedSize > format.MAX_MANIFEST) throw new Error('This service file is too large to open.');
  const chunks = [];
  for await (const c of await streamOf(zip, e)) chunks.push(c);
  let m;
  try { m = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('This service file is damaged.'); }
  return format.checkManifest(m);
}

// What is inside, without changing anything.
async function inspect(file) {
  const { zip, entries } = await openZip(file);
  try {
    const m = await readManifest(zip, entries);
    return { id: m.service.id, name: m.service.name, items: m.service.items.length, songs: m.songs.length, files: m.files.length, bytes: m.files.reduce((a, f) => a + f.size, 0) };
  } finally { zip.close(); }
}

async function importService({ file, mode, store, newId }) {
  const mediaDir = store.dir('media');
  const staging = fs.mkdtempSync(path.join(store.dir('incoming'), 'svc-'));
  const added = []; // media put in place, taken back out if anything fails
  let zip = null;
  try {
    const opened = await openZip(file);
    zip = opened.zip;
    const { entries } = opened;
    const m = await readManifest(zip, entries);

    // 1. Unpack and verify every file before touching the library.
    const staged = new Map();
    for (let i = 0; i < m.files.length; i++) {
      const f = m.files[i];
      const e = entries.get('media/' + f.path);
      if (!e || e.uncompressedSize !== f.size) throw new Error('This service file is incomplete (' + format.baseOf(f.path) + ').');
      const h = crypto.createHash('sha256');
      const tee = new Transform({ transform(c, _, cb) { h.update(c); cb(null, c); } });
      const at = path.join(staging, String(i));
      await pipeline(await streamOf(zip, e), tee, fs.createWriteStream(at));
      if (h.digest('hex') !== f.sha256) throw new Error('This service file is damaged (' + format.baseOf(f.path) + ').');
      staged.set(f, at);
    }

    // 2. Put media in place and point the service at it.
    const placedAt = await format.placeMedia(m.files, {
      exists: (rel) => fs.existsSync(path.join(mediaDir, rel)),
      same: async (f) => {
        const at = path.join(mediaDir, f.path);
        const st = await fs.promises.stat(at).catch(() => null);
        return !!st && st.isFile() && st.size === f.size && await hashFile(at) === f.sha256;
      },
      put: (f, rel) => {
        const at = path.join(mediaDir, rel);
        fs.mkdirSync(path.dirname(at), { recursive: true });
        fs.renameSync(staged.get(f), at);
        added.push(at);
      }
    });
    format.repoint(m, placedAt);

    // 3. Save. A backup first, so the whole import can be undone.
    store.backup('before-import');
    const lib = store.read('library.json', { songs: [] });
    const doc = store.read('services.json', { services: [] });
    const result = format.mergeService({ manifest: m, lib, doc, mode, newId });
    if (result.songsAdded) store.write('library.json', lib);
    store.write('services.json', doc);
    added.length = 0;
    return result;
  } catch (err) {
    for (const f of added) fs.rmSync(f, { force: true });
    throw err;
  } finally {
    if (zip) zip.close();
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = { exportService, importService, inspect, checkManifest: format.checkManifest };
