// Everything FaithScreens keeps on disk: atomic saves, dated backups, recovery
// from damaged files, and a recoverable bin for deleted media.
//
// Layout inside the app's data folder:
//   library/{library,services,settings}.json   live data (+ .bak = last save)
//   backups/<stamp>__<reason>/                  dated copies of those files
//   damaged/                                    unreadable files, kept for repair
//   deleted-media/<day>/                        media removed in the last 30 days
//   media/                                      images, videos, slide pages

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILES = ['library.json', 'services.json', 'settings.json'];
const DAY = 86400000;
const KEEP_DAYS = 30;
const KEEP_MIN = 10;              // never prune below this many, however old
const AUTO_BACKUP_GAP = 30 * 60000;
// Settings that belong to one computer: a restore never overwrites them.
const LOCAL_SETTINGS = ['displays', 'displayMeta', 'remote', 'backup', 'esvApiKey'];

const pad = (n) => String(n).padStart(2, '0');
function stampOf(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '_' +
    pad(d.getHours()) + '-' + pad(d.getMinutes()) + '-' + pad(d.getSeconds());
}
function timeOf(name) {
  const m = String(name).match(/^(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)-(\d\d)/);
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0;
}

function parseFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

// A usable copy has the shape the app expects, not merely valid JSON.
function looksRight(name, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (name === 'library.json') return Array.isArray(data.songs);
  if (name === 'services.json') return Array.isArray(data.services);
  return true;
}

function writeSafely(file, text) {
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, text, 'utf8');
    fs.fsyncSync(fd); // on disk before it replaces the old copy
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function uniqueName(dir, name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let out = name;
  for (let i = 2; fs.existsSync(path.join(dir, out)); i++) out = base + ' (' + i + ')' + ext;
  return out;
}

function createStore(root, opts = {}) {
  const now = opts.now || Date.now;
  const onRecovered = opts.onRecovered || (() => {});
  const onError = opts.onError || (() => {});
  const dir = (...p) => { const d = path.join(root, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
  const live = (name) => path.join(dir('library'), name);

  function listIn(backupsDir) {
    let names = [];
    try { names = fs.readdirSync(backupsDir); } catch { return []; }
    return names
      .map(id => ({ id, time: timeOf(id), reason: id.split('__')[1] || '' }))
      .filter(b => b.time)
      .sort((a, b) => b.time - a.time || (a.id < b.id ? 1 : -1));
  }

  // ----- Reading -----

  function read(name, fallback) {
    const file = live(name);
    let damaged = false;
    if (fs.existsSync(file)) {
      try {
        const data = parseFile(file);
        if (looksRight(name, data)) return data;
        damaged = true;
      } catch (err) {
        // A file that exists but cannot be opened (permissions, disk trouble)
        // is not an empty library. Stop rather than start over on top of it.
        if (!(err instanceof SyntaxError)) { onError('read', name, err); throw err; }
        damaged = true;
      }
    }
    const candidates = [{ from: 'previous save', file: file + '.bak' }]
      .concat(listIn(path.join(root, 'backups')).map(b => ({ from: b.id, file: path.join(root, 'backups', b.id, name) })));
    for (const c of candidates) {
      let data;
      try { data = parseFile(c.file); } catch { continue; }
      if (!looksRight(name, data)) continue;
      if (damaged) setAsideDamaged(file, name);
      writeSafely(file, JSON.stringify(data, null, 2));
      onRecovered({ name, from: c.from, time: timeOf(c.from) || null });
      return data;
    }
    if (damaged) {
      setAsideDamaged(file, name);
      onRecovered({ name, from: null, time: null });
    }
    return fallback;
  }

  function setAsideDamaged(file, name) {
    try { fs.renameSync(file, path.join(dir('damaged'), stampOf(now()) + '-' + name)); } catch {}
  }

  // ----- Saving -----

  function write(name, data) {
    if (!looksRight(name, data)) throw new Error('Refused to save ' + name + ': the data is incomplete.');
    const file = live(name);
    try {
      // Before changing anything, keep a dated copy if the last one is old.
      const last = listIn(path.join(root, 'backups'))[0];
      if (fs.existsSync(file) && (!last || now() - last.time > AUTO_BACKUP_GAP)) {
        try { backup('auto'); } catch (err) { onError('backup', name, err); }
      }
      if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
      writeSafely(file, JSON.stringify(data, null, 2));
    } catch (err) {
      onError('save', name, err);
      throw err;
    }
  }

  // ----- Backups -----

  function digest(folder) {
    const h = crypto.createHash('sha1');
    for (const f of FILES) {
      h.update(f);
      try { h.update(fs.readFileSync(path.join(folder, f))); } catch { h.update('-'); }
    }
    return h.digest('hex');
  }

  // Returns the backup's id, or null when nothing changed since the last one.
  function backup(reason, { force = false } = {}) {
    const from = dir('library');
    if (!FILES.some(f => fs.existsSync(path.join(from, f)))) return null;
    const all = dir('backups');
    const last = listIn(all)[0];
    if (!force && last && digest(path.join(all, last.id)) === digest(from)) return null;
    const id = uniqueName(all, stampOf(now()) + '__' + String(reason || 'manual').replace(/[^a-z0-9-]/gi, ''));
    const tmp = path.join(all, '.partial-' + id);
    fs.mkdirSync(tmp, { recursive: true });
    for (const f of FILES) {
      if (fs.existsSync(path.join(from, f))) fs.copyFileSync(path.join(from, f), path.join(tmp, f));
    }
    fs.renameSync(tmp, path.join(all, id)); // appears only once complete
    return id;
  }

  // Everything from the last two days, then the newest of each day.
  function prune() {
    const all = dir('backups');
    const t = now();
    const days = new Set();
    listIn(all).forEach((b, i) => {
      const day = b.id.slice(0, 10);
      const firstOfDay = !days.has(day);
      days.add(day);
      const age = t - b.time;
      const keep = i < KEEP_MIN || age < 2 * DAY || (age < KEEP_DAYS * DAY && firstOfDay);
      if (!keep) fs.rmSync(path.join(all, b.id), { recursive: true, force: true });
    });
    const bin = dir('deleted-media');
    for (const day of fs.readdirSync(bin)) {
      const at = timeOf(day + '_00-00-00');
      if (at && t - at > (KEEP_DAYS + 1) * DAY) fs.rmSync(path.join(bin, day), { recursive: true, force: true });
    }
  }

  function describe(folder) {
    const count = (f, k) => { try { return parseFile(path.join(folder, f))[k].length; } catch { return null; } };
    return { songs: count('library.json', 'songs'), services: count('services.json', 'services') };
  }

  function list(backupsDir) {
    const base = backupsDir || dir('backups');
    return listIn(base).map(b => ({ ...b, ...describe(path.join(base, b.id)) }));
  }

  // Put a backup back. The current state is backed up first, so a restore can
  // itself be undone. This computer's displays, remote and keys are kept.
  function restore(id, { backupsDir, mediaDir } = {}) {
    const base = backupsDir || dir('backups');
    const from = path.join(base, path.basename(String(id)));
    const next = {};
    for (const f of FILES) {
      if (!fs.existsSync(path.join(from, f))) continue;
      const data = parseFile(path.join(from, f)); // read all before writing any
      if (!looksRight(f, data)) throw new Error('That backup is damaged (' + f + ').');
      next[f] = data;
    }
    if (!next['library.json'] && !next['services.json']) throw new Error('That backup has no songs or services in it.');
    const undo = backup('before-restore', { force: true });
    if (next['settings.json']) {
      const current = read('settings.json', {});
      for (const k of LOCAL_SETTINGS) {
        if (k in current) next['settings.json'][k] = current[k]; else delete next['settings.json'][k];
      }
    }
    if (mediaDir && fs.existsSync(mediaDir)) copyNewSync(mediaDir, dir('media'));
    for (const f of Object.keys(next)) write(f, next[f]);
    return { undo };
  }

  function copyNewSync(from, to) {
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const a = path.join(from, e.name), b = path.join(to, e.name);
      if (e.isDirectory()) { fs.mkdirSync(b, { recursive: true }); copyNewSync(a, b); }
      else if (e.isFile() && !fs.existsSync(b)) fs.copyFileSync(a, b);
    }
  }

  // Copy backups and media to a second place (USB drive, synced folder).
  // Only new or changed files are copied. Nothing there is ever deleted
  // except this computer's own expired backups.
  async function mirror(target, label) {
    if (!fs.existsSync(target)) throw new Error('The backup folder is not available. Is the drive plugged in?');
    const base = path.join(target, 'FaithScreens Backup', String(label || 'computer').replace(/[^a-zA-Z0-9 _-]/g, '') || 'computer');
    const outB = path.join(base, 'backups');
    await fs.promises.mkdir(outB, { recursive: true });
    const mine = list();
    for (const b of mine) {
      const dest = path.join(outB, b.id);
      if (fs.existsSync(dest)) continue;
      const tmp = path.join(outB, '.partial-' + b.id);
      await fs.promises.mkdir(tmp, { recursive: true });
      for (const f of FILES) {
        const src = path.join(root, 'backups', b.id, f);
        if (!fs.existsSync(src)) continue;
        if (f === 'settings.json') {
          let s = {};
          try { s = parseFile(src); } catch {}
          for (const k of LOCAL_SETTINGS) delete s[k]; // keys never leave this computer
          await fs.promises.writeFile(path.join(tmp, f), JSON.stringify(s, null, 2));
        } else await fs.promises.copyFile(src, path.join(tmp, f));
      }
      await fs.promises.rename(tmp, dest);
    }
    const have = new Set(mine.map(b => b.id));
    for (const b of listIn(outB)) {
      if (!have.has(b.id) && now() - b.time > KEEP_DAYS * DAY) await fs.promises.rm(path.join(outB, b.id), { recursive: true, force: true });
    }
    let files = 0;
    const walk = async (from, to) => {
      await fs.promises.mkdir(to, { recursive: true });
      for (const e of await fs.promises.readdir(from, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        const a = path.join(from, e.name), b = path.join(to, e.name);
        if (e.isDirectory()) { await walk(a, b); continue; }
        if (!e.isFile()) continue;
        const sa = await fs.promises.stat(a);
        const sb = await fs.promises.stat(b).catch(() => null);
        if (sb && sb.size === sa.size) continue;
        await fs.promises.copyFile(a, b + '.partial');
        await fs.promises.rename(b + '.partial', b);
        files++;
      }
    };
    await walk(dir('media'), path.join(base, 'media'));
    return { folder: base, files, backups: mine.length };
  }

  // ----- Media -----

  function importMedia(file) {
    const m = dir('media');
    const name = uniqueName(m, path.basename(file)); // never replaces a namesake
    fs.copyFileSync(file, path.join(m, name));
    return name;
  }

  function binMedia(rel) {
    const m = dir('media');
    const from = path.resolve(m, String(rel));
    if (!from.startsWith(m + path.sep) || !fs.existsSync(from)) return null;
    const bin = dir('deleted-media', stampOf(now()).slice(0, 10));
    const to = path.join(bin, uniqueName(bin, path.basename(from)));
    fs.renameSync(from, to);
    return to;
  }

  return { root, dir, read, write, backup, prune, list, restore, mirror, importMedia, binMedia };
}

module.exports = { createStore, uniqueName, stampOf, timeOf, FILES };
