// WorshipTools migration.
//
// WorshipTools Presenter keeps an offline copy of the church's WorshipTools
// account (songs, services, media list, slide decks) in its own app data
// folder, as a Firestore cache in Chromium's IndexedDB. This module copies
// that cache, opens the copy with Electron's own IndexedDB reader, and turns
// it into FaithScreens songs, services and media.
//
// WorshipTools' files are only ever read, never changed. Only the Firestore
// document cache is read: the login details Presenter stores are not.
//
// Re-running is safe: imported records keep their WorshipTools id
// (song "wt-<id>", service "wt-svc-<id>") and are only rewritten when
// WorshipTools has a newer version than the last import.

const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const fs = require('fs');

const WT_FOLDER = 'worshiptools'; // media/worshiptools holds service-only files
const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.m4v']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp']);

// ---------- Finding and reading Presenter's data ----------

function defaultPresenterDir() {
  return path.join(app.getPath('appData'), 'Presenter');
}

function idbDir(presenterDir) {
  return path.join(presenterDir, 'IndexedDB', 'file__0.indexeddb.leveldb');
}

function looksLikePresenterDir(dir) {
  return !!dir && fs.existsSync(idbDir(dir));
}

// Runs inside a hidden window whose storage is the copied cache.
const READER_JS = `(async () => {
  const open = (name) => new Promise((ok, no) => {
    const r = indexedDB.open(name);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(new Error(String(r.error)));
    r.onupgradeneeded = () => { r.transaction.abort(); no(new Error('Database ' + name + ' is missing')); };
  });
  const getAll = (db, store) => new Promise((ok, no) => {
    const r = db.transaction(store).objectStore(store).getAll();
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(new Error(String(r.error)));
  });
  const dbs = await indexedDB.databases();
  const fsDb = dbs.find(d => /^firestore\\//.test(d.name));
  if (!fsDb) return { error: 'No WorshipTools data was found in this Presenter folder.' };
  const db = await open(fsDb.name);
  const stores = [...db.objectStoreNames].filter(n => /^remoteDocuments/.test(n));
  if (!stores.length) { db.close(); return { error: 'This version of Presenter stores its data in a format FaithScreens does not know yet.' }; }
  let best = [];
  for (const s of stores) {
    const rows = await getAll(db, s);
    if (rows.length > best.length) best = rows;
  }
  db.close();
  const docs = [];
  for (const row of best) {
    const d = row && row.document;
    if (d && d.name) docs.push({ name: d.name, fields: d.fields || {}, updateTime: d.updateTime || null });
  }
  return { docs };
})().catch(e => ({ error: String(e && e.message || e) }))`;

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(src)) {
    if (f === 'LOCK') continue;
    const s = path.join(src, f);
    const st = fs.statSync(s);
    if (st.isDirectory()) copyDir(s, path.join(dest, f));
    else fs.copyFileSync(s, path.join(dest, f));
  }
}

async function readPresenterStore(presenterDir) {
  if (!looksLikePresenterDir(presenterDir)) {
    return { error: 'WorshipTools Presenter data was not found in ' + presenterDir + '.' };
  }
  const part = 'wtimport-' + Date.now();
  const partDir = path.join(app.getPath('userData'), 'Partitions', part);
  copyDir(idbDir(presenterDir), path.join(partDir, 'IndexedDB', 'file__0.indexeddb.leveldb'));
  const page = path.join(partDir, 'reader.html');
  fs.writeFileSync(page, '<!doctype html><title>reader</title>');
  const ses = session.fromPartition('persist:' + part);
  const win = new BrowserWindow({
    show: false,
    webPreferences: { partition: 'persist:' + part, contextIsolation: true, nodeIntegration: false }
  });
  try {
    await win.loadFile(page);
    const res = await win.webContents.executeJavaScript(READER_JS);
    if (res.error) return res;
    return { docs: res.docs };
  } finally {
    // The copy includes Presenter's sign-in token, so it is deleted right away.
    try { win.destroy(); } catch {}
    try { await ses.clearStorageData(); } catch {}
    try { fs.rmSync(partDir, { recursive: true, force: true }); } catch {}
  }
}

// ---------- Firestore values to plain objects ----------

function plain(v) {
  if (!v || typeof v !== 'object') return v;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) {
    const t = v.timestampValue;
    return typeof t === 'string' ? t : (t && t.seconds != null ? new Date(t.seconds * 1000).toISOString() : null);
  }
  if ('referenceValue' in v) return v.referenceValue;
  if ('arrayValue' in v) return ((v.arrayValue && v.arrayValue.values) || []).map(plain);
  if ('mapValue' in v) {
    const o = {};
    for (const [k, x] of Object.entries((v.mapValue && v.mapValue.fields) || {})) o[k] = plain(x);
    return o;
  }
  return null;
}

// Group the documents by account: { <accountId>: { songs: [], cuelists: [], ... } }
function groupByAccount(docs) {
  const accounts = {};
  for (const d of docs) {
    const rel = String(d.name).split('/documents/')[1];
    if (!rel) continue;
    const parts = rel.split('/');
    if (parts[0] !== 'accounts' || parts.length !== 4) continue;
    const [, acct, coll, id] = parts;
    const a = accounts[acct] || (accounts[acct] = { songs: [], cuelists: [], media: [], slides: [], templates: [] });
    if (!a[coll]) continue;
    a[coll].push({ id, ...plain({ mapValue: { fields: d.fields } }) });
  }
  return accounts;
}

// ---------- Text helpers ----------

// WorshipTools stores slide text as Quill deltas, as a JSON string of one,
// or (older songs) as plain text.
function deltaText(x) {
  if (x == null) return '';
  if (typeof x === 'string') {
    const t = x.trim();
    if (t.startsWith('{') && t.includes('"ops"')) {
      try { return deltaText(JSON.parse(t)); } catch {}
    }
    return x;
  }
  if (Array.isArray(x)) return x.map(op => (op && typeof op.insert === 'string') ? op.insert : '').join('');
  if (typeof x === 'object' && Array.isArray(x.ops)) return deltaText(x.ops);
  return '';
}

function textLines(x) {
  return deltaText(x)
    .replace(/\r\n?/g, '\n')
    .replace(/ /g, ' ')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);
}

function safeFileName(name) {
  return String(name || 'file').replace(/[\/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) || 'file';
}

// Slide-deck folders follow the same character rules as slides:savePage.
function safeFolderName(name) {
  return String(name || 'slides').replace(/[^a-zA-Z0-9 _-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'slides';
}

function serviceDate(c) {
  const t = c.service && c.service.times && c.service.times[0] && c.service.times[0].time;
  return t || (c.data && c.data.cuelist_options && c.data.cuelist_options.date) || '';
}

// ---------- Songs ----------

// Turns a WorshipTools song into a FaithScreens song. Each WorshipTools slide
// keeps its exact line breaks (section.slides); repeated sections become one
// section plus a "WorshipTools order" arrangement.
function convertSong(wt) {
  const data = wt.data || {};
  const title = String(data.text_name || wt.name || 'Untitled').trim() || 'Untitled';
  const raw = (data.slides || []).map(s => ({
    id: s.slide_id || s.id || null,
    title: String(s.slide_title != null ? s.slide_title : (s.title || '')).trim(),
    lines: textLines(s.slide_content != null ? s.slide_content : s.content)
  })).filter(s => s.lines.length);

  const anyTitled = raw.some(s => s.title);
  const sections = [];
  const byLabel = new Map();
  const sequence = [];
  const slideLabel = new Map();
  let untitled = 0;
  let prevTitle = null;
  let current = null;

  for (const s of raw) {
    if (s.title && current && s.title === prevTitle) {
      current.parts.push(s.lines);
      if (s.id) slideLabel.set(s.id, current);
      continue;
    }
    // A new run of slides.
    const base = s.title ? normalizeTitle(s.title) : (anyTitled ? 'Slide ' : 'Verse ') + (++untitled);
    current = { label: base, parts: [s.lines] };
    prevTitle = s.title || null;
    sequence.push(current);
    if (s.id) slideLabel.set(s.id, current);
  }

  // Merge runs that repeat an earlier section with the same words; give
  // different words under a repeated name a numbered label.
  const order = [];
  for (const run of sequence) {
    const key = JSON.stringify(run.parts);
    let label = run.label;
    const existing = byLabel.get(label);
    if (existing && existing.key !== key) {
      let n = 2;
      while (byLabel.has(label + ' #' + n) && byLabel.get(label + ' #' + n).key !== key) n++;
      label = label + ' #' + n;
    }
    if (!byLabel.has(label)) {
      // slides keeps WorshipTools' own line breaks between slides.
      const section = { label, lines: run.parts.flat(), slides: run.parts };
      byLabel.set(label, { key, section });
      sections.push(section);
    }
    run.label = label;
    order.push(label);
  }
  for (const [id, run] of slideLabel) slideLabel.set(id, run.label);

  const song = {
    title,
    author: String(data.text_artist || '').trim(),
    copyright: String(data.text_copyright || '').trim(),
    sections
  };
  if (data.text_ccli) song.ccli = String(data.text_ccli).trim();
  if (data.defaultKey) song.key = String(data.defaultKey);

  const arrangements = [];
  if (order.length !== sections.length) arrangements.push({ name: 'WorshipTools order', order });
  for (const o of data.song_orders || []) {
    const labels = [];
    for (const id of o.order || []) {
      const l = slideLabel.get(id);
      if (l && labels[labels.length - 1] !== l) labels.push(l);
    }
    const name = String(o.name || '').trim() || 'Order ' + (arrangements.length + 1);
    if (labels.length && !arrangements.some(a => a.name === name)) arrangements.push({ name, order: labels });
  }
  if (arrangements.length) song.arrangements = arrangements;
  if (arrangements.length && arrangements[0].name === 'WorshipTools order') song.defaultArrangement = 'WorshipTools order';
  return song;
}

function normalizeTitle(t) {
  // "VERSE 1" -> "Verse 1", "TITLE" -> "Title"; mixed case is left alone.
  if (t === t.toUpperCase() && /[A-Z]/.test(t)) return t.toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase());
  return t;
}

// ---------- Plan ----------

// Works out everything the import would do, without writing anything.
// opts: { presenterDir, accountId, since (YYYY-MM-DD or ''), library, services, mediaDir }
function buildPlan(store, opts) {
  const acct = store.accounts[opts.accountId];
  const presenterMedia = path.join(opts.presenterDir, 'media', opts.accountId);
  const library = opts.library;
  const servicesDoc = opts.services;

  const mediaById = new Map(acct.media.map(m => [m.id, m]));
  const deckById = new Map(acct.slides.map(s => [s.id, s]));
  const wtSongs = new Map(acct.songs.map(s => [s.id, s]));

  // Existing FaithScreens songs that did not come from WorshipTools, by title,
  // so a hymn that already exists is reused rather than duplicated.
  // The bundled sample hymns ("song-seed...") give way to the church's own
  // WorshipTools copy instead.
  const ownByTitle = new Map();
  const seedByTitle = new Map();
  for (const s of library.songs) {
    const id = String(s.id);
    if (id.startsWith('wt-')) continue;
    (id.startsWith('song-seed') ? seedByTitle : ownByTitle).set(String(s.title).toLowerCase().trim(), s);
  }
  const replaceSeeds = []; // { seedId, wtId }
  const existingById = new Map(library.songs.map(s => [s.id, s]));

  const songPlan = { add: [], update: [], same: 0, matched: 0, empty: 0 };
  const songIdMap = new Map(); // WorshipTools id -> FaithScreens id
  for (const wt of acct.songs) {
    const fsId = 'wt-' + wt.id;
    const conv = convertSong(wt);
    const mod = String(wt.mod || (wt.data && wt.data.mod) || '');
    if (!conv.sections.length) { songPlan.empty++; continue; }
    const titleKey = conv.title.toLowerCase();
    const own = ownByTitle.get(titleKey);
    if (own && !existingById.has(fsId)) { songIdMap.set(wt.id, own.id); songPlan.matched++; continue; }
    const seed = seedByTitle.get(titleKey);
    if (seed && !existingById.has(fsId)) {
      replaceSeeds.push({ seedId: seed.id, wtId: fsId });
      seedByTitle.delete(titleKey);
    }
    songIdMap.set(wt.id, fsId);
    conv.id = fsId;
    conv.source = { kind: 'worshiptools', id: wt.id, mod };
    const prev = existingById.get(fsId);
    if (!prev) songPlan.add.push(conv);
    else if (!prev.source || prev.source.mod !== mod) songPlan.update.push(conv);
    else songPlan.same++;
  }

  // Services, newest first.
  const since = opts.since || '';
  const cuelists = acct.cuelists
    .map(c => ({ c, date: serviceDate(c) }))
    .filter(x => !since || x.date.slice(0, 10) >= since)
    .sort((a, b) => b.date.localeCompare(a.date));
  const existingSvc = new Map(servicesDoc.services.map(s => [s.id, s]));

  const mediaUse = new Map(); // media id -> { asBackground, asCue, lastUsed, services }
  const useMedia = (id, how, date) => {
    const u = mediaUse.get(id) || { asBackground: false, asCue: false, lastUsed: '', services: 0 };
    if (how === 'bg') u.asBackground = true; else u.asCue = true;
    if (date > u.lastUsed) u.lastUsed = date;
    u.services++;
    mediaUse.set(id, u);
  };
  const songBg = new Map(); // FaithScreens song id -> media id from its latest service
  const skipped = { groups: 0, blanks: 0, deletedSongs: 0, deletedMedia: 0, other: 0 };
  const svcPlan = { add: [], update: [], same: 0 };

  for (const { c, date } of cuelists) {
    const id = 'wt-svc-' + c.id;
    const mod = String(c.mod || '');
    const items = [];
    for (const q of (c.data && c.data.cues) || []) {
      const fg = q.cue_foreground || {};
      const bg = q.cue_background || {};
      const itemId = 'it-wt-' + (q.cue_id || Math.random().toString(36).slice(2));
      const bgMedia = bg.type === 'media' && bg.media ? bg.media : null;
      if (q.cue_type === 'g') { skipped.groups++; continue; }
      if (fg.type === 'text') {
        const songId = songIdMap.get(fg.text);
        if (!songId) { skipped.deletedSongs++; continue; }
        const wt = wtSongs.get(fg.text);
        items.push({ type: 'song', songId, title: wt ? convertSong(wt).title : (q.displayName || ''), id: itemId });
        if (bgMedia && mediaById.has(bgMedia)) {
          useMedia(bgMedia, 'bg', date);
          if (!songBg.has(songId)) songBg.set(songId, bgMedia); // newest service wins
        }
      } else if (fg.type === 'presentation') {
        const m = mediaById.get(fg.presentation);
        if (!m) { skipped.deletedMedia++; continue; }
        useMedia(m.id, 'cue', date);
        items.push({ _media: m.id, id: itemId });
      } else if (fg.type === 'slides') {
        const deck = fg.presentation && deckById.get(fg.presentation);
        if (deck) {
          const body = ((deck.data && deck.data.slides) || []).map(sl =>
            (sl.layers || []).filter(l => l.type === 'content').map(l => textLines(l.content).join('\n')).filter(Boolean).join('\n')
          ).filter(Boolean).join('\n\n');
          if (body) { items.push({ type: 'text', title: deck.name || q.displayName || 'Slides', body, id: itemId }); continue; }
        }
        if (bgMedia && mediaById.has(bgMedia)) { useMedia(bgMedia, 'cue', date); items.push({ _media: bgMedia, id: itemId }); }
        else skipped.blanks++;
      } else if (fg.type === 'googleSlides' && fg.presentation) {
        items.push({
          type: 'slides', name: q.displayName || 'Google Slides', pages: [], folder: null,
          source: { kind: 'google', url: 'https://docs.google.com/presentation/d/' + fg.presentation + '/edit' },
          id: itemId
        });
      } else if (!fg.type && bgMedia) {
        if (!mediaById.has(bgMedia)) { skipped.deletedMedia++; continue; }
        useMedia(bgMedia, 'cue', date);
        items.push({ _media: bgMedia, id: itemId });
      } else if (!fg.type && !bg.type) {
        skipped.blanks++;
      } else {
        skipped.other++;
      }
    }
    const svc = { id, name: (c.data && c.data.cuelist_title) || c.name || 'WorshipTools service', date, items, source: { kind: 'worshiptools', id: c.id, mod } };
    const prev = existingSvc.get(id);
    if (!prev) svcPlan.add.push(svc);
    else if (!prev.source || prev.source.mod !== mod) svcPlan.update.push(svc);
    else svcPlan.same++;
  }

  // Every image and video in the WorshipTools media library comes along too
  // (as backgrounds), as long as the file is on this Mac.
  for (const m of acct.media) {
    const t = m.data && m.data.type;
    if ((t === 'i' || t === 'v') && !mediaUse.has(m.id)) {
      mediaUse.set(m.id, { asBackground: true, asCue: false, lastUsed: '', services: 0 });
    }
  }

  // Where each media file lives on this Mac, if it is here at all.
  const media = [];
  for (const [mid, use] of mediaUse) {
    const m = mediaById.get(mid);
    const key = (m.data && (m.data.cloudKey || m.data.key)) || m.id;
    const file = path.join(presenterMedia, key);
    const rendered = path.join(presenterMedia, m.id);
    const type = (m.data && m.data.type) || '';
    const ext = path.extname(key).toLowerCase();
    const hasFile = fs.existsSync(file);
    let pages = [];
    if (type === 'p' && fs.existsSync(rendered)) {
      pages = fs.readdirSync(rendered).filter(f => /^\d+\.(jpe?g|png)$/i.test(f))
        .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    }
    const kind = type === 'p' ? 'slides' : (type === 'v' || VIDEO_EXT.has(ext) ? 'video' : 'image');
    media.push({
      id: mid, name: m.name || key, kind, file: hasFile ? file : null,
      rendered: pages.length ? { dir: rendered, pages } : null,
      size: (m.data && m.data.size) || 0, ...use,
      available: kind === 'slides' ? (pages.length > 0 || hasFile) : hasFile
    });
  }

  const missing = media.filter(m => !m.available && (m.services > 0));
  missing.sort((a, b) => b.lastUsed.localeCompare(a.lastUsed));
  const unusedMissing = media.filter(m => !m.available && m.services === 0).length;

  return {
    accountId: opts.accountId,
    songs: songPlan, songIdMap, songBg, replaceSeeds,
    services: svcPlan, serviceCount: cuelists.length,
    media, missing, unusedMissing,
    skipped
  };
}

function summarize(plan) {
  const avail = plan.media.filter(m => m.available);
  return {
    songs: { add: plan.songs.add.length, update: plan.songs.update.length, same: plan.songs.same, matched: plan.songs.matched, empty: plan.songs.empty, replacesSamples: plan.replaceSeeds.length },
    services: { total: plan.serviceCount, add: plan.services.add.length, update: plan.services.update.length, same: plan.services.same },
    media: {
      total: plan.media.length,
      available: avail.length,
      missingUsed: plan.missing.length,
      missingUnused: plan.unusedMissing,
      missingBytes: plan.missing.reduce((n, m) => n + (m.size || 0), 0)
    },
    missing: plan.missing.slice(0, 200).map(m => ({ name: m.name, kind: m.kind, lastUsed: m.lastUsed.slice(0, 10), services: m.services })),
    skipped: plan.skipped
  };
}

// ---------- Apply ----------

function sameFile(a, b) {
  try { return fs.statSync(a).size === fs.statSync(b).size; } catch { return false; }
}

// Copies a file into the media store, reusing an identical copy if one is
// already there. Returns the stored path relative to mediaDir.
async function storeFile(src, mediaDir, sub, name, tag) {
  const dir = sub ? path.join(mediaDir, sub) : mediaDir;
  fs.mkdirSync(dir, { recursive: true });
  let fileName = safeFileName(name);
  if (!path.extname(fileName)) fileName += path.extname(src);
  let dest = path.join(dir, fileName);
  if (fs.existsSync(dest) && !sameFile(src, dest)) {
    const ext = path.extname(fileName);
    fileName = path.basename(fileName, ext) + ' (' + tag + ')' + ext;
    dest = path.join(dir, fileName);
  }
  if (!fs.existsSync(dest)) await fs.promises.copyFile(src, dest);
  return sub ? sub + '/' + fileName : fileName;
}

function mediaUrl(rel) {
  return 'wtmedia://' + rel.split('/').map(encodeURIComponent).join('/');
}

// Writes the plan into the library, services and media folder.
// io: { mediaDir, getLibrary, saveLibrary, getServices, saveServices, progress }
async function applyPlan(plan, io) {
  const say = io.progress || (() => {});
  const mediaDir = io.mediaDir;
  const stored = new Map(); // media id -> service item fields (minus id)
  let copied = 0;
  const failed = [];

  const usable = plan.media.filter(m => m.available);
  for (let i = 0; i < usable.length; i++) {
    const m = usable[i];
    say('Copying media ' + (i + 1) + ' of ' + usable.length);
    const tag = 'wt-' + m.id.slice(0, 6);
    try {
      if (m.kind === 'slides') {
        const base = path.basename(m.name, path.extname(m.name));
        let source = null;
        if (m.file) {
          const rel = await storeFile(m.file, mediaDir, WT_FOLDER, m.name, tag);
          source = { kind: 'file', path: path.join(mediaDir, rel) };
        }
        let folder = null;
        let pages = [];
        if (m.rendered) {
          folder = safeFolderName(base) + '-' + tag;
          const dir = path.join(mediaDir, folder);
          fs.mkdirSync(dir, { recursive: true });
          for (let n = 0; n < m.rendered.pages.length; n++) {
            const p = m.rendered.pages[n];
            const file = 'page-' + String(n + 1).padStart(2, '0') + path.extname(p).toLowerCase();
            const dest = path.join(dir, file);
            if (!fs.existsSync(dest)) await fs.promises.copyFile(path.join(m.rendered.dir, p), dest);
            pages.push('wtmedia://' + encodeURIComponent(folder) + '/' + file);
          }
        }
        stored.set(m.id, { type: 'slides', name: base, pages, folder, source });
      } else {
        // Backgrounds go in the main media list; announcement videos and other
        // one-off service files go in media/worshiptools so they don't crowd it.
        const sub = m.asBackground ? '' : WT_FOLDER;
        const rel = await storeFile(m.file, mediaDir, sub, m.name, tag);
        stored.set(m.id, { type: 'media', name: path.basename(rel), url: mediaUrl(rel), kind: m.kind });
      }
      copied++;
    } catch (err) {
      failed.push({ name: m.name, reason: err.message });
    }
  }

  // Songs
  say('Saving songs');
  const lib = io.getLibrary();
  const doc = io.getServices();

  // Sample hymns replaced by the church's WorshipTools copy: anything added
  // to the sample in FaithScreens moves across, and services follow it.
  const seedSwap = new Map();
  for (const { seedId, wtId } of plan.replaceSeeds) {
    const seed = lib.songs.find(s => s.id === seedId);
    const wt = plan.songs.add.find(s => s.id === wtId);
    if (!seed || !wt) continue;
    if (seed.notation) wt.notation = seed.notation;
    if (seed.background) wt.background = seed.background;
    if (seed.arrangements && seed.arrangements.length) {
      const names = new Set((wt.arrangements || []).map(a => a.name));
      wt.arrangements = [...(wt.arrangements || []), ...seed.arrangements.filter(a => !names.has(a.name))];
    }
    seedSwap.set(seedId, wtId);
  }
  if (seedSwap.size) {
    lib.songs = lib.songs.filter(s => !seedSwap.has(s.id));
    for (const svc of doc.services) {
      for (const it of svc.items) if (it.type === 'song' && seedSwap.has(it.songId)) it.songId = seedSwap.get(it.songId);
    }
  }
  const byId = new Map(lib.songs.map((s, i) => [s.id, i]));
  const upsert = (song) => {
    const i = byId.get(song.id);
    if (i == null) { lib.songs.push(song); byId.set(song.id, lib.songs.length - 1); return; }
    const prev = lib.songs[i];
    // Keep what was added in FaithScreens: sheet music, a chosen background,
    // and any arrangements that did not come from WorshipTools.
    const wtNames = new Set((song.arrangements || []).map(a => a.name));
    const ownArr = (prev.arrangements || []).filter(a => !wtNames.has(a.name));
    const merged = { ...song };
    if (prev.notation) merged.notation = prev.notation;
    if (prev.background) merged.background = prev.background;
    if (ownArr.length) merged.arrangements = [...(song.arrangements || []), ...ownArr];
    if (prev.defaultArrangement && (merged.arrangements || []).some(a => a.name === prev.defaultArrangement)) {
      merged.defaultArrangement = prev.defaultArrangement;
    }
    lib.songs[i] = merged;
  };
  for (const s of plan.songs.add) upsert(s);
  for (const s of plan.songs.update) upsert(s);

  // A song with no background of its own gets the one its latest
  // WorshipTools service used.
  let backgrounds = 0;
  for (const [songId, mid] of plan.songBg) {
    const i = byId.get(songId);
    const st = stored.get(mid);
    if (i == null || !st || st.type !== 'media') continue;
    if (!lib.songs[i].background) {
      lib.songs[i].background = { type: st.kind, value: st.name, url: st.url };
      backgrounds++;
    }
  }
  lib.songs.sort((a, b) => String(a.title).localeCompare(String(b.title)));
  io.saveLibrary(lib);

  // Services
  say('Saving services');
  let missingItems = 0;
  const resolve = (svc) => ({
    ...svc,
    items: svc.items.map(it => {
      if (!it._media) return it;
      const st = stored.get(it._media);
      if (!st) { missingItems++; return null; }
      return { ...st, id: it.id };
    }).filter(Boolean)
  });
  for (const svc of plan.services.update) {
    const i = doc.services.findIndex(s => s.id === svc.id);
    if (i >= 0) doc.services[i] = resolve(svc);
  }
  for (const svc of plan.services.add) doc.services.push(resolve(svc));
  io.saveServices(doc);

  return {
    songsAdded: plan.songs.add.length,
    songsUpdated: plan.songs.update.length,
    songsMatched: plan.songs.matched,
    samplesReplaced: seedSwap.size,
    servicesAdded: plan.services.add.length,
    servicesUpdated: plan.services.update.length,
    mediaCopied: copied,
    backgrounds,
    itemsMissingMedia: missingItems,
    failed,
    newestServiceId: (plan.services.add[0] || plan.services.update[0] || {}).id || null
  };
}

module.exports = {
  defaultPresenterDir, looksLikePresenterDir, readPresenterStore,
  groupByAccount, buildPlan, summarize, applyPlan, convertSong, textLines
};
