// The rules for .faithservice and .faithsongs files, shared by the desktop app
// and the browser planner so both always write files the other can open.
// Pure logic: no disk, no browser storage.
(function (root) {
  const FORMAT = 'faithscreens-service';
  const SONGS_FORMAT = 'faithscreens-songs';
  const VERSION = 1;
  const MAX_MANIFEST = 50 * 1024 * 1024;
  const MAX_FILES = 20000;
  const MEDIA_EXT = /\.(png|jpe?g|gif|webp|svg|mp4|m4v|mov|webm)$/i;

  const clone = (x) => JSON.parse(JSON.stringify(x));
  const baseOf = (rel) => rel.slice(rel.lastIndexOf('/') + 1);
  const dirOf = (rel) => rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '.';
  const relOf = (url) => {
    if (typeof url !== 'string' || !url.startsWith('wtmedia://')) return null;
    try { return decodeURIComponent(url.slice(10)).replace(/^\/+/, ''); } catch { return null; }
  };
  const urlOf = (rel) => 'wtmedia://' + rel.split('/').map(encodeURIComponent).join('/');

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

  // The service, its songs and the media they use, ready to be written out.
  function collect(service, library) {
    const svc = clone(service);
    const ids = new Set(svc.items.filter(i => i.type === 'song').map(i => i.songId));
    const songs = clone(library.songs.filter(s => ids.has(s.id)));
    const missing = svc.items.filter(i => i.type === 'song' && !songs.some(s => s.id === i.songId)).map(i => i.title || 'Song');
    // A path on this computer means nothing on another one.
    for (const it of svc.items) if (it.source && it.source.kind === 'file') delete it.source;
    const rels = new Set();
    mapUrls(svc, songs, (u) => { const r = relOf(u); if (r) rels.add(r); });
    return { service: svc, songs, rels: [...rels], missing };
  }

  const buildManifest = ({ service, songs, files, app }) =>
    ({ format: FORMAT, version: VERSION, app: app || '', exportedAt: new Date().toISOString(), service, songs, files });

  const str = (v) => typeof v === 'string';
  const goodSong = (x) => !!x && str(x.id) && str(x.title) && Array.isArray(x.sections) &&
    x.sections.every(c => c && str(c.label) && Array.isArray(c.lines) && c.lines.every(str));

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
    if (!m.songs.every(goodSong)) bad('a song is incomplete');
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

  // Put the files in place. Identical files are reused; a different file with
  // the same name gets a new name, and a deck's folder moves as one.
  // io: { exists(rel), same(file), put(file, rel) }
  async function placeMedia(files, io) {
    const free = async (rel) => {
      if (!await io.exists(rel)) return rel;
      const at = rel.lastIndexOf('.') > rel.lastIndexOf('/') ? rel.lastIndexOf('.') : rel.length;
      for (let n = 2; ; n++) {
        const next = rel.slice(0, at) + ' ' + n + rel.slice(at);
        if (!await io.exists(next)) return next;
      }
    };
    const moved = new Map(), folders = new Map(), groups = new Map();
    for (const f of files) {
      const dir = dirOf(f.path);
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push(f);
    }
    for (const [dir, list] of groups) {
      let target = dir;
      if (dir !== '.') {
        for (const f of list) if (await io.exists(f.path) && !await io.same(f)) { target = null; break; }
        for (let n = 2; !target; n++) if (!await io.exists(dir + ' ' + n)) target = dir + ' ' + n;
        folders.set(dir, target);
      }
      for (const f of list) {
        if (target === dir && await io.same(f)) { moved.set(f.path, f.path); continue; }
        const rel = await free(target === '.' ? baseOf(f.path) : target + '/' + baseOf(f.path));
        await io.put(f, rel);
        moved.set(f.path, rel);
      }
    }
    return { moved, folders };
  }

  // Point the service and songs at where the media ended up. Anything that was
  // not included in the file (or is not a media address) is dropped.
  function repoint(m, { moved, folders }) {
    const svc = m.service;
    mapUrls(svc, m.songs, (u) => {
      const r = relOf(u);
      return r && moved.has(r) ? urlOf(moved.get(r)) : '';
    });
    for (const it of svc.items) {
      if (it.type === 'slides') {
        it.pages = it.pages.filter(Boolean);
        if (it.folder && folders.has(it.folder)) it.folder = folders.get(it.folder);
        else delete it.folder;
        if (it.source && !(it.source.kind === 'google' && /^https:\/\/docs\.google\.com\//.test(it.source.url))) delete it.source;
      }
      if (it.type === 'media' && it.url) it.name = baseOf(relOf(it.url));
    }
    for (const s of m.songs) {
      if (s.background && s.background.type !== 'color') {
        if (s.background.url) s.background.value = baseOf(relOf(s.background.url)); else delete s.background;
      }
      if (s.notation) for (const k of Object.keys(s.notation)) if (!s.notation[k]) delete s.notation[k];
    }
  }

  const lyricsOf = (s) => JSON.stringify(s.sections.map(x => [x.label, x.lines]));
  const sameTitle = (a, b) => a.title.toLowerCase() === b.title.toLowerCase();

  // Add songs to a library without ever overwriting one that is there.
  function mergeSongs(lib, songs, { newId, from }) {
    const ids = new Map();
    let added = 0, reused = 0;
    for (const s of songs) {
      const twin = lib.songs.find(x => x.id === s.id && lyricsOf(x) === lyricsOf(s)) ||
        lib.songs.find(x => sameTitle(x, s) && lyricsOf(x) === lyricsOf(s));
      if (twin) { ids.set(s.id, twin.id); reused++; continue; }
      const old = s.id;
      if (lib.songs.some(x => x.id === s.id)) s.id = newId('song');
      if (lib.songs.some(x => sameTitle(x, s))) s.title += ' (from ' + from + ')';
      ids.set(old, s.id);
      lib.songs.push(s);
      added++;
    }
    lib.songs.sort((a, b) => a.title.localeCompare(b.title));
    return { ids, added, reused };
  }

  // mode: 'replace' swaps the service with the same id; 'both' adds a copy.
  function mergeService({ manifest, lib, doc, mode, newId }) {
    const svc = manifest.service;
    const { ids, added, reused } = mergeSongs(lib, manifest.songs, { newId, from: svc.name });
    for (const it of svc.items) if (it.type === 'song' && ids.has(it.songId)) it.songId = ids.get(it.songId);
    const at = doc.services.findIndex(s => s.id === svc.id);
    if (at >= 0 && mode === 'replace') doc.services[at] = svc;
    else {
      if (at >= 0) { svc.id = newId('svc'); svc.name += ' (imported)'; }
      doc.services.push(svc);
    }
    return { serviceId: svc.id, name: svc.name, songsAdded: added, songsReused: reused, files: manifest.files.length };
  }

  // A church's song list for the planner: words only, no media.
  function buildSongsFile(lib) {
    const songs = clone(lib.songs);
    for (const s of songs) { delete s.background; delete s.notation; }
    return { format: SONGS_FORMAT, version: VERSION, exportedAt: new Date().toISOString(), songs };
  }

  function checkSongsFile(m) {
    if (!m || m.format !== SONGS_FORMAT || !Array.isArray(m.songs)) throw new Error('This is not a FaithScreens songs file.');
    if (!(m.version <= VERSION)) throw new Error('This songs file was made by a newer FaithScreens.');
    if (!m.songs.every(goodSong)) throw new Error('This songs file is damaged.');
    for (const s of m.songs) { delete s.background; delete s.notation; }
    return m;
  }

  const api = { MAX_MANIFEST, MAX_FILES, relOf, urlOf, baseOf, mapUrls, collect, buildManifest, checkManifest,
    placeMedia, repoint, mergeSongs, mergeService, buildSongsFile, checkSongsFile };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ServiceFormat = api;
})(this);
