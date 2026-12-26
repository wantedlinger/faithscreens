// The browser planner's stand-in for preload.js. Same functions, but songs,
// services and media live in this browser (IndexedDB) and are never uploaded.
// Anything only the Sunday computer can do is a harmless no-op here.
(function () {
  const F = window.ServiceFormat;
  const MAX_FILE = 1024 * 1024 * 1024;
  const VIDEO = /\.(mp4|mov|webm|m4v)$/i;
  const newId = (p) => p + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);

  // ---------- storage ----------

  const opened = new Promise((resolve, reject) => {
    const r = indexedDB.open('faithscreens-planner', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('docs'); r.result.createObjectStore('media'); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  // Resolves only once the browser has really stored it.
  async function tx(stores, mode, work) {
    const db = await opened;
    return new Promise((resolve, reject) => {
      const t = db.transaction(stores, mode);
      const req = work(t);
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = t.onabort = () => reject(t.error || new Error('The browser could not save this.'));
    });
  }
  const readDoc = async (name, fallback) => (await tx(['docs'], 'readonly', t => t.objectStore('docs').get(name))) || fallback;
  async function writeDoc(name, value) {
    try { await tx(['docs'], 'readwrite', t => t.objectStore('docs').put(value, name)); } catch (err) {
      const full = err && err.name === 'QuotaExceededError';
      tell((full ? 'This browser is out of space.' : 'The browser could not save this.') + ' Your last change is NOT saved.', 'error');
      throw err;
    }
  }
  const media = {
    get: (rel) => tx(['media'], 'readonly', t => t.objectStore('media').get(rel)),
    put: (rel, blob) => tx(['media'], 'readwrite', t => t.objectStore('media').put(blob, rel)),
    remove: (rel) => tx(['media'], 'readwrite', t => t.objectStore('media').delete(rel)),
    keys: () => tx(['media'], 'readonly', t => t.objectStore('media').getAllKeys())
  };
  const library = () => readDoc('library', { songs: [] });
  const services = () => readDoc('services', { services: [] });

  // In the page, media addresses are "media/<name>", answered by sw.js from
  // this browser's storage. In files they are "wtmedia://<name>".
  const pageUrl = (rel) => 'media/' + rel.split('/').map(encodeURIComponent).join('/');
  const toFile = (u) => typeof u === 'string' && u.startsWith('media/') ? 'wtmedia://' + u.slice(6) : u;
  const toPage = (u) => typeof u === 'string' && u.startsWith('wtmedia://') ? 'media/' + u.slice(10) : u;
  async function freeName(name) {
    const clean = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/^\.+/, '') || 'file';
    const taken = new Set((await media.keys()).map(k => k.toLowerCase()));
    const dot = clean.lastIndexOf('.') > 0 ? clean.lastIndexOf('.') : clean.length;
    let out = clean;
    for (let n = 2; taken.has(out.toLowerCase()); n++) out = clean.slice(0, dot) + ' ' + n + clean.slice(dot);
    return out;
  }

  // ---------- notices ----------

  const waiting = [];
  let show = null;
  function tell(text, level) { const n = { text, level: level || 'warn' }; if (show) show(n); else waiting.push(n); }

  // ---------- files in and out (replaceable, so tests need no file dialogs) ----------

  const io = window.plannerFiles = {
    pick: (accept, multiple) => new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.multiple = !!multiple;
      input.onchange = () => resolve([...input.files]);
      input.oncancel = () => resolve([]);
      input.click();
    }),
    download: (blob, name) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
  };
  const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());
  const sha256 = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');

  async function writeServiceFile(id) {
    const doc = await services();
    const service = doc.services.find(s => s.id === id);
    if (!service) throw new Error('That service could not be found.');
    const copy = JSON.parse(JSON.stringify({ service, songs: (await library()).songs }));
    F.mapUrls(copy.service, copy.songs, toFile);
    const { service: svc, songs, rels, missing } = F.collect(copy.service, { songs: copy.songs });
    const files = [], parts = {};
    let total = 0;
    for (const rel of rels) {
      const blob = await media.get(rel);
      if (!blob) { missing.push(F.baseOf(rel)); continue; }
      total += blob.size;
      if (total > MAX_FILE) throw new Error('This service has more than 1 GB of media, which is too much for a browser. Leave the largest videos out and add them on the church computer.');
      const bytes = await bytesOf(blob);
      files.push({ path: rel, size: bytes.length, sha256: await sha256(bytes) });
      parts['media/' + rel] = [bytes, { level: 0 }];
    }
    const manifest = F.buildManifest({ service: svc, songs, files, app: 'planner' });
    const zip = fflate.zipSync({ 'manifest.json': fflate.strToU8(JSON.stringify(manifest)), ...parts });
    return { blob: new Blob([zip], { type: 'application/zip' }), name: service.name, songs: songs.length, files: files.length, missing };
  }

  function readServiceFile(bytes) {
    let entries, m;
    try {
      entries = fflate.unzipSync(bytes, { filter: (f) => f.name === 'manifest.json' && f.originalSize <= F.MAX_MANIFEST });
    } catch { throw new Error('This is not a FaithScreens service file.'); }
    if (!entries['manifest.json']) throw new Error('This is not a FaithScreens service file.');
    try { m = JSON.parse(fflate.strFromU8(entries['manifest.json'])); } catch { throw new Error('This service file is damaged.'); }
    F.checkManifest(m);
    const want = new Map(m.files.map(f => ['media/' + f.path, f]));
    let parts;
    // Only listed files, stored exactly at their listed size.
    try { parts = fflate.unzipSync(bytes, { filter: (f) => want.has(f.name) && f.compression === 0 && f.originalSize === want.get(f.name).size }); } catch { throw new Error('This service file is damaged.'); }
    return { m, parts };
  }

  async function openServiceFile(file) {
    if (file.size > MAX_FILE) throw new Error('This file is over 1 GB, which is too large for a browser. Open it on the church computer.');
    const { m, parts } = readServiceFile(await bytesOf(file));
    for (const f of m.files) {
      const bytes = parts['media/' + f.path];
      if (!bytes) throw new Error('This service file is incomplete (' + F.baseOf(f.path) + ').');
      if (await sha256(bytes) !== f.sha256) throw new Error('This service file is damaged (' + F.baseOf(f.path) + ').');
    }
    let doc = await services();
    let mode = 'both';
    const mine = doc.services.find(s => s.id === m.service.id);
    if (mine && confirm('"' + mine.name + '" is already in this browser.\n\nOK replaces your running order with the one in the file. Cancel keeps both.')) mode = 'replace';
    const added = [];
    try {
      const at = await F.placeMedia(m.files, {
        exists: async (rel) => (await media.keys()).some(k => k.toLowerCase() === rel.toLowerCase() || k.toLowerCase().startsWith(rel.toLowerCase() + '/')),
        same: async (f) => { const b = await media.get(f.path); return !!b && b.size === f.size && await sha256(await bytesOf(b)) === f.sha256; },
        put: async (f, rel) => { await media.put(rel, new Blob([parts['media/' + f.path]])); added.push(rel); }
      });
      F.repoint(m, at);
      F.mapUrls(m.service, m.songs, toPage);
      const lib = await library();
      doc = await services();
      const result = F.mergeService({ manifest: m, lib, doc, mode, newId });
      // Songs and services are saved together or not at all.
      await tx(['docs'], 'readwrite', t => { const s = t.objectStore('docs'); s.put(lib, 'library'); s.put(doc, 'services'); });
      return result;
    } catch (err) {
      for (const rel of added) await media.remove(rel).catch(() => {});
      throw err;
    }
  }

  // ---------- startup ----------

  const ready = (async () => {
    if (!navigator.locks || !crypto.subtle || !navigator.serviceWorker) {
      throw new Error('This browser is too old, or the page is not on a secure address. Use a current Chrome, Edge, Safari or Firefox.');
    }
    // Two tabs would overwrite each other's saves.
    const alone = await new Promise((resolve) => {
      navigator.locks.request('faithscreens-planner', { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        return lock ? new Promise(() => {}) : undefined;
      });
    });
    if (!alone) throw new Error('The planner is already open in another tab. Use that one, or close it and reload this page.');
    await opened;
    await navigator.serviceWorker.register('sw.js');
    if (!navigator.serviceWorker.controller) {
      await Promise.race([
        new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true })),
        new Promise(r => setTimeout(r, 4000))
      ]);
      if (!navigator.serviceWorker.controller) tell('Pictures and videos may not show until you reload this page.');
    }
  })();
  ready.catch((err) => {
    document.body.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'planner-stop';
    p.textContent = err.message || 'The planner could not start in this browser. Private windows often block saving.';
    document.body.appendChild(p);
  });
  let asked = false;
  function keepStorage() { // ask the browser not to clear this data to save space
    if (asked || !navigator.storage || !navigator.storage.persist) return;
    asked = true;
    navigator.storage.persist().catch(() => {});
  }

  // ---------- settings ----------

  const DEFAULTS = {
    theme: {
      fontFamily: 'Helvetica Neue', fontSize: 64, fontWeight: 600, textColor: '#ffffff', textShadow: true, textTransform: 'none',
      stream: { bgColor: '#000000', fontSize: 44, band: true, showMeta: true },
      align: 'center', valign: 'center', lineHeight: 1.35, background: { type: 'color', value: '#000000' },
      showLabels: false, maxLinesPerSlide: 4, transition: 'fade'
    },
    displays: { main: 'auto', stage: 'auto', stream: 'window' }, displayMeta: {}, lastServiceId: '', lastBibleId: '', esvApiKey: '',
    remote: { enabled: false, lan: false, port: 7777, key: '' }, backup: { folder: '', lastCopy: 0 },
    outputs: {
      main: { caption: 'title', customCaption: '', showNotation: true },
      stage: { showClock: true, showNext: true, showNotation: true },
      stream: { caption: 'title', customCaption: '', showNotation: true }
    }
  };
  const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
  function merge(base, patch) {
    const out = { ...base };
    for (const [k, v] of Object.entries(patch || {})) {
      out[k] = plain(v) && plain(base[k]) && k !== 'background' && k !== 'logo' && k !== 'watermark' ? merge(base[k], v) : v;
    }
    return out;
  }
  const getSettings = async () => merge(DEFAULTS, await readDoc('settings', {}));

  // ---------- the functions the screens call ----------

  const picked = new Map(); // decks chosen in this visit
  const nothing = async () => null;
  const attempt = async (work) => { try { return await work(); } catch (err) { return { error: err.message }; } };
  const api = {
    planner: true,
    platform: /Mac|iPhone|iPad/.test(navigator.platform) ? 'darwin' : 'web',

    getLibrary: library,
    saveSong: async (song) => {
      const lib = await library();
      if (!song.id) song.id = newId('song');
      const i = lib.songs.findIndex(s => s.id === song.id);
      if (i >= 0) lib.songs[i] = song; else lib.songs.push(song);
      lib.songs.sort((a, b) => a.title.localeCompare(b.title));
      await writeDoc('library', lib);
      keepStorage();
      return song;
    },
    deleteSong: async (id) => {
      const lib = await library();
      lib.songs = lib.songs.filter(s => s.id !== id);
      await writeDoc('library', lib);
      return true;
    },
    importSongs: async () => {
      const files = await io.pick('.txt,.md,.cho,.chopro,.chordpro,.crd,.pro,.xml,.lyrics,.usr', true);
      const lib = await library();
      const failed = [];
      let imported = 0;
      for (const file of files) {
        try {
          const song = SongParser.parseSongFile(await file.text(), file.name);
          if (!song || !song.sections || !song.sections.length) throw new Error('No lyric content found');
          if (lib.songs.some(s => s.title.toLowerCase() === song.title.toLowerCase())) throw new Error('A song with this title already exists');
          song.id = newId('song');
          lib.songs.push(song);
          imported++;
        } catch (err) { failed.push({ file: file.name, reason: err.message }); }
      }
      lib.songs.sort((a, b) => a.title.localeCompare(b.title));
      if (imported) await writeDoc('library', lib);
      return { imported, failed };
    },
    songsFile: () => attempt(async () => {
      const [file] = await io.pick('.faithsongs');
      if (!file) return { canceled: true };
      if (file.size > F.MAX_MANIFEST) throw new Error('This songs file is too large to open.');
      let m;
      try { m = JSON.parse(await file.text()); } catch { throw new Error('This is not a FaithScreens songs file.'); }
      F.checkSongsFile(m);
      const lib = await library();
      const r = F.mergeSongs(lib, m.songs, { newId, from: 'songs file' });
      await writeDoc('library', lib);
      keepStorage();
      return { ok: true, message: r.added + ' songs added, ' + r.reused + ' already here.' };
    }),

    importMedia: async () => {
      const added = [];
      for (const file of await io.pick('.jpg,.jpeg,.png,.gif,.webp,.mp4,.mov,.webm,.m4v', true)) {
        const name = await freeName(file.name);
        try { await media.put(name, file); added.push(name); } catch { tell(file.name + ' did not fit in this browser\'s storage.', 'error'); }
      }
      return added;
    },
    listMedia: async () => (await media.keys()).filter(k => !k.includes('/'))
      .map(k => ({ name: k, url: pageUrl(k), kind: VIDEO.test(k) ? 'video' : 'image' })),
    deleteMedia: async (name) => { await media.remove(name); return true; },
    pickNotation: async (songId) => {
      const [file] = await io.pick('.png,.jpg,.jpeg,.svg,.webp');
      if (!file) return null;
      const rel = 'notation/' + String(songId).replace(/[^a-zA-Z0-9_-]/g, '') + '/' + Date.now().toString(36) + '-' + file.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-');
      await media.put(rel, file);
      return pageUrl(rel);
    },

    // If the planner cannot start, the page already says why: go no further.
    getSettings: async () => { await ready.catch(() => new Promise(() => {})); return getSettings(); },
    setSettings: async (patch) => { const next = merge(await getSettings(), patch); await writeDoc('settings', next); return next; },

    listBibles: async () => ['asv', 'bsb', 'kjv'],
    loadBible: async (id) => {
      try { return JSON.parse((await (await fetch('bibles/' + encodeURIComponent(id) + '.json')).text()).replace(/^\uFEFF/, '')); } catch { return null; }
    },
    esvLookup: async () => ({ error: 'ESV is only available on the church computer.' }),

    getServices: services,
    saveServices: async (doc) => { await writeDoc('services', doc); keepStorage(); return true; },
    saveServiceFile: (id) => attempt(async () => {
      const r = await writeServiceFile(id);
      const file = (r.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/^\.+/, '').trim() || 'Service') + '.faithservice';
      io.download(r.blob, file);
      return { ok: true, file, songs: r.songs, files: r.files, missing: r.missing };
    }),
    openServiceFile: () => attempt(async () => {
      const [file] = await io.pick('.faithservice');
      return file ? { ok: true, ...await openServiceFile(file) } : { canceled: true };
    }),

    pickSlidesPdf: async () => {
      const [file] = await io.pick('.pdf,.pptx,.ppt,.key');
      if (!file) return null;
      const token = newId('deck') + '/' + file.name;
      picked.set(token, file);
      return token;
    },
    convertSlides: async (token) => {
      if (!picked.has(token)) return { error: 'Choose the PDF again with + Slides. The browser does not keep the original file.' };
      if (!/\.pdf$/i.test(token)) return { error: 'The browser planner reads PDF decks. In PowerPoint or Keynote, export the deck as PDF and choose that file.' };
      return { pdf: token };
    },
    readSlidesPdf: async (token) => ({ name: picked.get(token).name.replace(/\.pdf$/i, ''), data: await bytesOf(picked.get(token)) }),
    saveSlidePage: async ({ folder, index, dataUrl }) => {
      const safe = String(folder).replace(/[^a-zA-Z0-9 _.-]/g, '').trim() || 'slides';
      const rel = safe + '/page-' + String(index).padStart(2, '0') + '.png';
      const raw = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
      await media.put(rel, new Blob([Uint8Array.from(raw, c => c.charCodeAt(0))], { type: 'image/png' }));
      return pageUrl(rel);
    },
    removeSlidesFolder: async (folder) => {
      for (const k of await media.keys()) if (k.startsWith(folder + '/')) await media.remove(k);
      return true;
    },
    fetchGoogleSlides: async () => ({ error: 'In Google Slides choose File > Download > PDF, then add that PDF with + Slides.' }),

    // Preview only: the state comes straight back instead of going to a projector.
    sendOutputState: (state) => { if (render) render(state); },
    onPreviewRender: (cb) => { render = cb; },
    getNotices: async () => waiting.splice(0),
    onNotice: (cb) => { show = cb; },
    displaysInfo: async () => ({ count: 1, hasExternal: false }),
    listDisplays: async () => [],
    resolvedDisplays: async () => Object.fromEntries(['main', 'stage', 'stream'].map(k => [k, { pref: 'auto', mode: 'auto' }])),
    outputIsOpen: async () => ({ main: false, stage: false, stream: false }),
    listBackups: async () => ({ backups: [], folder: '', lastCopy: 0 })
  };
  let render = null;
  for (const name of ['openOutput', 'identifyDisplays', 'reopenOutput', 'openLibraryFolder', 'wtScan', 'wtPreview', 'wtImport', 'backupNow',
    'chooseBackupFolder', 'clearBackupFolder', 'restoreBackup', 'restoreFromFolder', 'recoverSession']) api[name] = nothing;
  for (const name of ['saveSession', 'onWtProgress', 'onDisplaysChanged', 'onOutputStatus', 'onRemoteCommand', 'onRemoteStatus', 'onRender']) api[name] = () => {};
  window.api = api;
})();
