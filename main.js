// FaithScreens - Electron main process
// Manages the control window, the projector output window, the song library,
// media files, settings, and the bundled offline Bible data.

const { app, BrowserWindow, ipcMain, dialog, screen, protocol, shell, net, powerSaveBlocker, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { parseSongFile } = require('./src/shared/parser');
const wtImport = require('./wtimport');
const { createStore } = require('./src/main/storage');
const { planDisplayChange } = require('./src/main/displays');
const { newKey, authorize } = require('./src/main/remote-auth');
const { serveMedia } = require('./src/main/media-protocol');
const serviceFile = require('./src/main/service-file');
const serviceFormat = require('./src/shared/service-format');

let controlWin = null;
let outputWin = null;
let streamWin = null; // lower-thirds output for livestream capture
let stageWin = null;  // confidence monitor for the platform/worship team
let outputDisplayId = null; // which display the main output occupies

// Last state pushed to the output window, so a re-opened output stays in sync.
let lastOutputState = { mode: 'clear', slide: null, theme: null, background: null };

// ---------- Paths & storage ----------

function userDir(...parts) {
  const dir = path.join(app.getPath('userData'), ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function libraryPath() { return path.join(userDir('library'), 'library.json'); }
function mediaDir() { return userDir('media'); }

// Problems the operator should know about, shown in the control window. Kept
// until that window has loaded, since most of them happen during startup.
const notices = [];
function notice(text, level) {
  const n = { text, level: level || 'warn' };
  notices.push(n);
  logLine(n.level, text);
  notifyControl('app:notice', n);
}

function logLine(level, text) {
  try {
    const file = path.join(userDir('logs'), 'app.log');
    try { if (fs.statSync(file).size > 1000000) fs.renameSync(file, file + '.old'); } catch {}
    fs.appendFileSync(file, new Date().toISOString() + ' ' + level + ' ' + text + '\n');
  } catch {}
}

const FILE_LABELS = { 'library.json': 'song library', 'services.json': 'services', 'settings.json': 'settings' };

let storeInstance = null;
function store() {
  if (!storeInstance) {
    storeInstance = createStore(app.getPath('userData'), {
      onRecovered: ({ name, from, time }) => {
        const what = FILE_LABELS[name];
        if (!from) notice('The saved ' + what + ' could not be read and no backup was found. The damaged file was kept in the "damaged" folder.', 'error');
        else notice('The saved ' + what + ' was damaged, so FaithScreens went back to ' +
          (time ? 'the backup from ' + new Date(time).toLocaleString() : 'the previous save') + '. Check that nothing is missing.');
      },
      onError: (action, name, err) => {
        if (action === 'backup') notice('A backup could not be made: ' + err.message);
        else notice('Could not ' + action + ' your ' + FILE_LABELS[name] + ': ' + err.message + (action === 'save' ? '. Your last change is NOT saved.' : ''), 'error');
      }
    });
  }
  return storeInstance;
}

function getLibrary() { return store().read('library.json', { songs: [] }); }
function saveLibrary(lib) { store().write('library.json', lib); }
function getServices() { return store().read('services.json', { services: [] }); }
function saveServices(doc) { store().write('services.json', doc); }

const DEFAULT_SETTINGS = {
  theme: {
    fontFamily: 'Helvetica Neue',
    fontSize: 64,
    fontWeight: 600,
    textColor: '#ffffff',
    textShadow: true,
    textTransform: 'none',
    stream: {
      bgColor: '#000000',
      fontSize: 44,
      band: true,
      showMeta: true
    },
    align: 'center',
    valign: 'center',
    lineHeight: 1.35,
    background: { type: 'color', value: '#000000' },
    showLabels: false,
    maxLinesPerSlide: 4,
    transition: 'fade'
  },
  // Which physical display each output uses: 'auto' (pick for me),
  // 'window' (a draggable window), or a display id (pin it, and open it
  // there automatically every time the app starts).
  displays: { main: 'auto', stage: 'auto', stream: 'window' },
  // A fingerprint of each pinned display (label and bounds). macOS can hand
  // out different display ids after a reboot or a cable swap, so the id alone
  // is not enough to find the projector again.
  displayMeta: {},
  // What the operator had open last time, restored on the next launch.
  lastServiceId: '',
  lastBibleId: '',
  // Free key from api.esv.org enables the ESV translation (online).
  esvApiKey: '',
  // Local HTTP remote control (Stream Deck / Bitfocus Companion / phone).
  remote: { enabled: false, lan: false, port: 7777, key: '' },
  // Optional second place for backups (USB drive or a synced folder).
  backup: { folder: '', lastCopy: 0 },
  // What each output shows beyond the lyrics themselves.
  outputs: {
    main: { caption: 'title', customCaption: '', showNotation: true },
    stage: { showClock: true, showNext: true, showNotation: true },
    stream: { caption: 'title', customCaption: '', showNotation: true }
  }
};

function getSettings() {
  const s = store().read('settings.json', {});
  const theme = { ...DEFAULT_SETTINGS.theme, ...(s.theme || {}) };
  theme.stream = { ...DEFAULT_SETTINGS.theme.stream, ...((s.theme || {}).stream || {}) };
  const displays = { ...DEFAULT_SETTINGS.displays, ...(s.displays || {}) };
  const displayMeta = { ...(s.displayMeta || {}) };
  const remote = { ...DEFAULT_SETTINGS.remote, ...(s.remote || {}) };
  const backup = { ...DEFAULT_SETTINGS.backup, ...(s.backup || {}) };
  const so = s.outputs || {};
  const outputs = {
    main: { ...DEFAULT_SETTINGS.outputs.main, ...(so.main || {}) },
    stage: { ...DEFAULT_SETTINGS.outputs.stage, ...(so.stage || {}) },
    stream: { ...DEFAULT_SETTINGS.outputs.stream, ...(so.stream || {}) }
  };
  return { ...DEFAULT_SETTINGS, ...s, theme, displays, displayMeta, remote, backup, outputs };
}

// ---------- Windows ----------

const SCREENSHOT_MODE = !!process.env.WT_SCREENSHOT;

// Test runs must never touch the real library: give them their own userData.
if (SCREENSHOT_MODE) {
  app.setPath('userData', path.join(require('os').tmpdir(), 'faithscreens-test-data'));
}

// Only one copy may run: two would overwrite each other's saves. Opening the
// app again brings the running copy forward instead.
const isFirstCopy = SCREENSHOT_MODE || app.requestSingleInstanceLock();
if (!isFirstCopy) app.exit(0);
app.on('second-instance', () => {
  if (!controlWin) return;
  if (controlWin.isMinimized()) controlWin.restore();
  controlWin.focus();
});

process.on('uncaughtException', (err) => {
  notice('Something went wrong: ' + err.message, 'error');
  logLine('error', String(err.stack));
});
process.on('unhandledRejection', (err) => logLine('error', 'Unhandled: ' + String((err && err.stack) || err)));

// One-time migration: this app was branded "WT Presenter" before becoming
// FaithScreens, and userData follows the product name. Carry the existing
// library, services, settings, and media across so nothing is lost.
// The data folder follows the product name, which has changed twice
// (WT Presenter, then Selah Screens). On first launch under a new name, carry
// the whole library across so nothing is lost.
const LEGACY_APP_FOLDERS = ['Selah Screens', 'WT Presenter'];

function migrateOldUserData() {
  try {
    const newDir = app.getPath('userData');
    if (fs.existsSync(path.join(newDir, 'library', 'library.json'))) return;
    for (const legacy of LEGACY_APP_FOLDERS) {
      const oldDir = path.join(path.dirname(newDir), legacy);
      if (!fs.existsSync(path.join(oldDir, 'library'))) continue;
      for (const folder of ['library', 'media', 'bibles']) {
        const from = path.join(oldDir, folder);
        if (fs.existsSync(from)) fs.cpSync(from, path.join(newDir, folder), { recursive: true });
      }
      console.log('Carried the library over from "' + legacy + '".');
      return;
    }
  } catch (err) {
    console.error('Could not carry the previous library over:', err);
  }
}

// Seed bundled sample songs (public-domain hymns). Additive: each sample
// file is imported once, tracked in library.seededFiles - so app updates add
// NEW hymns to existing libraries, but a hymn the user deleted stays deleted.
function seedLibraryIfEmpty() {
  const dir = path.join(__dirname, 'sample-songs');
  const lib = getLibrary();
  lib.seededFiles = lib.seededFiles || [];
  let changed = false;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith('.') || lib.seededFiles.includes(f)) continue;
      const song = parseSongFile(fs.readFileSync(path.join(dir, f), 'utf8').replace(/^﻿/, ''), f);
      lib.seededFiles.push(f);
      changed = true;
      if (!song || !song.sections.length) continue;
      const existing = lib.songs.find(s => s.title.toLowerCase() === song.title.toLowerCase());
      if (existing) {
        // Refresh untouched seed songs (e.g. a hymn we expanded); leave
        // user-created or edited songs alone.
        if (String(existing.id).startsWith('song-seed')) {
          existing.sections = song.sections;
          existing.author = existing.author || song.author;
        }
        continue;
      }
      song.id = 'song-seed-' + f.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
      lib.songs.push(song);
    }
  } catch {}
  if (changed) {
    lib.songs.sort((a, b) => a.title.localeCompare(b.title));
    saveLibrary(lib);
  }

  // Also seed a starter background if the media library is empty.
  try {
    const mDir = mediaDir();
    if (fs.readdirSync(mDir).filter(f => !f.startsWith('.')).length === 0) {
      const sample = path.join(__dirname, 'assets', 'Sample Gradient.png');
      if (fs.existsSync(sample)) fs.copyFileSync(sample, path.join(mDir, 'Sample Gradient.png'));
    }
  } catch {}
}

let quitConfirmed = false;
let lastSession = null;     // what the operator window had open, for recovery
let recoverSession = null;  // set only after a crash

// Stop after three crashes in a minute rather than reload forever.
const crashes = {};
function reloadAllowed(which) {
  const t = Date.now();
  crashes[which] = (crashes[which] || []).filter(x => t - x < 60000).concat(t);
  if (crashes[which].length <= 3) return true;
  notice('The ' + which + ' window keeps stopping. Quit and reopen FaithScreens.', 'error');
  return false;
}

// Shared by all three outputs: where it is, staying awake, crash recovery.
const placed = { main: null, stage: null, stream: null };
const waiting = new Set(); // outputs whose screen was unplugged while showing
let awakeId = null;

function trackOutput(which, win, displayId) {
  placed[which] = displayId == null ? null : displayId;
  waiting.delete(which);
  updateAwake();
  win.webContents.on('render-process-gone', (e, details) => {
    if (details.reason === 'clean-exit' || win.isDestroyed()) return;
    logLine('error', which + ' output stopped: ' + details.reason);
    if (reloadAllowed(which)) win.webContents.reload(); // did-finish-load resends the slide
  });
  win.on('closed', () => { placed[which] = null; updateAwake(); });
}

// While any output is open, the computer and its screens must not sleep.
function updateAwake() {
  const on = [outputWin, stageWin, streamWin].some(w => w && !w.isDestroyed());
  if (on && awakeId == null) awakeId = powerSaveBlocker.start('prevent-display-sleep');
  if (!on && awakeId != null) { powerSaveBlocker.stop(awakeId); awakeId = null; }
}

const OUTPUT_NAMES = { main: 'main screen', stage: 'stage display', stream: 'stream' };
const outputWindow = (which) => ({ main: outputWin, stage: stageWin, stream: streamWin })[which];

// The display an output would fill right now, or null for a plain window.
function targetDisplay(which) {
  const r = resolveDisplay(getSettings().displays[which], which);
  if (r.mode === 'display') return r.display.id;
  if (r.mode !== 'auto' || r.missing || which === 'stream') return null;
  const primary = screen.getPrimaryDisplay().id;
  const taken = Object.keys(placed).filter(k => k !== which).map(k => placed[k]);
  const free = screen.getAllDisplays().find(d => d.id !== primary && !taken.includes(d.id));
  return free ? free.id : null;
}

// A screen was unplugged or plugged in. Without this, the system would move
// the lyrics window on top of the operator's own screen.
let displayTimer = null;
function onDisplaysChanged() {
  clearTimeout(displayTimer);
  displayTimer = setTimeout(() => {
    const plan = planDisplayChange({
      displayIds: screen.getAllDisplays().map(d => d.id), placed, waiting, target: targetDisplay
    });
    for (const which of plan.close) {
      const win = outputWindow(which);
      if (!win) continue;
      waiting.add(which);
      suppressCloseNotify[which] = true;
      win.close();
      notice('The ' + OUTPUT_NAMES[which] + ' was disconnected. It will come back by itself when it is plugged in again.');
    }
    for (const which of plan.open) {
      openOutput(which);
      notice('The ' + OUTPUT_NAMES[which] + ' is connected again.', 'ok');
    }
    notifyControl('displays:changed', null);
  }, 800);
}

function openOutput(which) {
  if (which === 'main') openOutputWindow();
  if (which === 'stage') openStageWindow();
  if (which === 'stream') openStreamWindow();
}

function createControlWindow() {
  controlWin = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 640,
    show: !SCREENSHOT_MODE,
    title: 'FaithScreens',
    backgroundColor: '#16181d',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  controlWin.loadFile(path.join(__dirname, 'src', 'control', 'index.html'));
  // Closing this window takes the projector down with it, so ask first.
  controlWin.on('close', (e) => {
    if (SCREENSHOT_MODE || quitConfirmed || !(outputWin || streamWin || stageWin)) return;
    const choice = dialog.showMessageBoxSync(controlWin, {
      type: 'warning',
      buttons: ['Keep running', 'Quit'],
      defaultId: 0,
      cancelId: 0,
      message: 'Quit FaithScreens?',
      detail: 'The screens are still on. Quitting turns off the main screen, stage display and stream.'
    });
    if (choice === 0) e.preventDefault(); else quitConfirmed = true;
  });
  // If this window crashes, the audience screens keep showing what they were
  // showing while it reloads and picks up where it was.
  controlWin.webContents.on('render-process-gone', (e, details) => {
    if (details.reason === 'clean-exit') return;
    recoverSession = lastSession;
    logLine('error', 'Operator window stopped: ' + details.reason);
    notice('This window stopped working and was reopened. The screens kept showing the current slide.');
    if (!reloadAllowed('control')) return;
    controlWin.webContents.reload();
  });
  controlWin.on('unresponsive', () => {
    if (SCREENSHOT_MODE) return;
    const choice = dialog.showMessageBoxSync({
      type: 'warning', buttons: ['Wait', 'Reload'], defaultId: 0, cancelId: 0,
      message: 'The operator window is not responding.',
      detail: 'Reloading keeps the current slide on screen.'
    });
    if (choice === 1) controlWin.webContents.forcefullyCrashRenderer();
  });
  controlWin.on('closed', () => {
    controlWin = null;
    if (outputWin) outputWin.close();
    if (streamWin) streamWin.close();
    if (stageWin) stageWin.close();
  });
}

// Resolve where an output should go based on its saved display preference:
// 'window' (draggable window), 'auto' (pick for me), or a pinned display id.
function displayFingerprint(d) {
  return {
    label: d.label || '',
    width: d.bounds.width,
    height: d.bounds.height,
    x: d.bounds.x,
    y: d.bounds.y,
    internal: !!d.internal
  };
}

// Find the display an output is pinned to. Ids are tried first, then the
// saved fingerprint, because macOS can renumber displays after a reboot or
// when the projector is unplugged and plugged back in. When a match is found
// under a new id, the id is rewritten so it stays correct from then on.
function resolveDisplay(pref, which) {
  if (pref === 'window') return { mode: 'window' };
  if (!pref || pref === 'auto') return { mode: 'auto' };

  const all = screen.getAllDisplays();
  let d = all.find(x => String(x.id) === String(pref));
  let rematched = false;

  if (!d && which) {
    const meta = (getSettings().displayMeta || {})[which];
    if (meta) {
      const sameSize = (x) => x.bounds.width === meta.width && x.bounds.height === meta.height;
      d = (meta.label && all.find(x => x.label === meta.label && sameSize(x)))
        || all.find(x => sameSize(x) && x.bounds.x === meta.x && x.bounds.y === meta.y)
        || all.find(x => sameSize(x) && !!x.internal === !!meta.internal);
      if (d) rematched = true;
    }
  }
  if (!d) return { mode: 'auto', missing: true };

  if (rematched) {
    try {
      const current = getSettings();
      current.displays[which] = String(d.id);
      current.displayMeta[which] = displayFingerprint(d);
      store().write('settings.json', current);
    } catch {}
  }
  return { mode: 'display', display: d, rematched };
}

const suppressCloseNotify = { main: false, stage: false, stream: false };

function openOutputWindow() {
  if (outputWin) {
    outputWin.focus();
    return;
  }
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const r = resolveDisplay(getSettings().displays.main, 'main');
  const external = r.mode === 'display' ? r.display
    : r.mode === 'auto' ? displays.find(d => d.id !== primary.id)
    : null;

  const opts = {
    title: 'FaithScreens Output',
    backgroundColor: '#000000',
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  };

  if (external) {
    opts.x = external.bounds.x;
    opts.y = external.bounds.y;
    opts.width = external.bounds.width;
    opts.height = external.bounds.height;
  } else {
    opts.width = 960;
    opts.height = 540;
    opts.frame = true;
  }

  outputWin = new BrowserWindow(opts);
  outputDisplayId = external ? external.id : null;
  trackOutput('main', outputWin, external && external.id);
  if (external) outputWin.setFullScreen(true);
  outputWin.loadFile(path.join(__dirname, 'src', 'output', 'output.html'));
  outputWin.on('closed', () => {
    outputWin = null;
    outputDisplayId = null;
    if (suppressCloseNotify.main) { suppressCloseNotify.main = false; return; }
    notifyControl('output:status', { which: 'main', open: false });
  });
  outputWin.webContents.on('did-finish-load', () => {
    outputWin.webContents.send('render', lastOutputState);
  });
  notifyControl('output:status', { which: 'main', open: true, external: !!external });
}

function openStreamWindow() {
  if (streamWin) {
    streamWin.focus();
    return;
  }
  const r = resolveDisplay(getSettings().displays.stream, 'stream');
  const opts = {
    width: 1280,
    height: 720,
    title: 'FaithScreens Stream (Lower Thirds)',
    backgroundColor: '#000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  };
  if (r.mode === 'display') {
    opts.x = r.display.bounds.x;
    opts.y = r.display.bounds.y;
    opts.width = r.display.bounds.width;
    opts.height = r.display.bounds.height;
    opts.frame = false;
  }
  streamWin = new BrowserWindow(opts);
  trackOutput('stream', streamWin, r.mode === 'display' ? r.display.id : null);
  if (r.mode === 'display') streamWin.setFullScreen(true);
  else streamWin.setAspectRatio(16 / 9);
  streamWin.loadFile(path.join(__dirname, 'src', 'output', 'stream.html'));
  streamWin.on('closed', () => {
    streamWin = null;
    if (suppressCloseNotify.stream) { suppressCloseNotify.stream = false; return; }
    notifyControl('output:status', { which: 'stream', open: false });
  });
  streamWin.webContents.on('did-finish-load', () => {
    streamWin.webContents.send('render', lastOutputState);
  });
  notifyControl('output:status', { which: 'stream', open: true });
}

function openStageWindow() {
  if (stageWin) {
    stageWin.focus();
    return;
  }
  // Pinned display wins; 'auto' prefers an external display the main output
  // isn't already using; 'window' stays windowed.
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const r = resolveDisplay(getSettings().displays.stage, 'stage');
  const free = r.mode === 'display' ? r.display
    : r.mode === 'auto' ? displays.find(d => d.id !== primary.id && d.id !== outputDisplayId)
    : null;

  const opts = {
    title: 'FaithScreens Stage Display',
    backgroundColor: '#000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  };
  if (free) {
    opts.x = free.bounds.x;
    opts.y = free.bounds.y;
    opts.width = free.bounds.width;
    opts.height = free.bounds.height;
    opts.frame = false;
  } else {
    opts.width = 1024;
    opts.height = 576;
  }

  stageWin = new BrowserWindow(opts);
  trackOutput('stage', stageWin, free && free.id);
  if (free) stageWin.setFullScreen(true);
  stageWin.loadFile(path.join(__dirname, 'src', 'output', 'stage.html'));
  stageWin.on('closed', () => {
    stageWin = null;
    if (suppressCloseNotify.stage) { suppressCloseNotify.stage = false; return; }
    notifyControl('output:status', { which: 'stage', open: false });
  });
  stageWin.webContents.on('did-finish-load', () => {
    stageWin.webContents.send('render', lastOutputState);
  });
  notifyControl('output:status', { which: 'stage', open: true, external: !!free });
}

function notifyControl(channel, payload) {
  if (controlWin && !controlWin.isDestroyed()) controlWin.webContents.send(channel, payload);
}

// ---------- App lifecycle ----------

protocol.registerSchemesAsPrivileged([{ scheme: 'wtmedia', privileges: { stream: true } }]);

// On Windows, the browser's own alert() and confirm() leave text boxes unable
// to take typing until the window is clicked away from, so use system ones.
ipcMain.on('dialog:sync', (e, { text, ask }) => {
  const [message, ...rest] = String(text).split('\n\n');
  e.returnValue = dialog.showMessageBoxSync(controlWin, {
    type: ask ? 'question' : 'info', title: 'FaithScreens', message, detail: rest.join('\n\n'),
    buttons: ask ? ['OK', 'Cancel'] : ['OK'], defaultId: 0, cancelId: ask ? 1 : 0, noLink: true
  }) === 0;
});

app.whenReady().then(() => {
  if (!isFirstCopy) return;
  // Windows would show Electron's developer menu, with a Reload shortcut.
  if (process.platform === 'win32') Menu.setApplicationMenu(null);
  // Serve imported media files to the renderers via wtmedia://<file> or
  // wtmedia://<slides-folder>/<page>. Resolved paths must stay inside the
  // media directory.
  protocol.handle('wtmedia', (request) => serveMedia(request, mediaDir()));
  migrateOldUserData();
  // If the saved files are there but cannot be opened, stop here. Starting
  // with an empty library would save over the real one.
  try { getLibrary(); getServices(); getSettings(); } catch (err) {
    dialog.showErrorBox('FaithScreens cannot open your library',
      err.message + '\n\nNothing has been changed. Check that this folder can be opened:\n' + app.getPath('userData'));
    app.exit(1);
    return;
  }
  seedLibraryIfEmpty();
  if (SCREENSHOT_MODE && process.env.WT_TEST_ESV) {
    fs.copyFileSync(process.env.WT_TEST_ESV, path.join(userDir('bibles'), 'esv.json'));
  }
  try { store().backup('launch'); store().prune(); } catch (err) { notice('A backup could not be made: ' + err.message); }
  screen.on('display-added', onDisplaysChanged);
  screen.on('display-removed', onDisplaysChanged);
  createControlWindow();
  if (!SCREENSHOT_MODE) setTimeout(copyToSecondPlace, 20000);
  applyRemoteServer(getSettings().remote);
  if (SCREENSHOT_MODE) (process.env.WT_TEST === 'safety' ? runSafetyTest : runScreenshotMode)();

  // Outputs pinned to a specific display open on their display at launch,
  // showing the default background until something goes live.
  if (!SCREENSHOT_MODE) {
    setTimeout(() => {
      const d = getSettings().displays;
      const pinned = (v) => v && v !== 'auto' && v !== 'window';
      if (pinned(d.main) && !outputWin) openOutputWindow();
      if (pinned(d.stage) && !stageWin) openStageWindow();
      if (pinned(d.stream) && !streamWin) openStreamWindow();
    }, 1200);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createControlWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

// ---------- IPC: library ----------

ipcMain.handle('library:get', () => getLibrary());

ipcMain.handle('library:saveSong', (e, song) => {
  const lib = getLibrary();
  if (!song.id) song.id = 'song-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  const i = lib.songs.findIndex(s => s.id === song.id);
  if (i >= 0) lib.songs[i] = song; else lib.songs.push(song);
  lib.songs.sort((a, b) => a.title.localeCompare(b.title));
  saveLibrary(lib);
  return song;
});

ipcMain.handle('library:deleteSong', (e, id) => {
  store().backup('before-delete');
  const lib = getLibrary();
  lib.songs = lib.songs.filter(s => s.id !== id);
  saveLibrary(lib);
  return true;
});

ipcMain.handle('library:importDialog', async () => {
  const res = await dialog.showOpenDialog(controlWin, {
    title: 'Import songs',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Song files', extensions: ['txt', 'md', 'cho', 'chopro', 'chordpro', 'crd', 'pro', 'xml', 'lyrics', 'usr'] },
      { name: 'All files', extensions: ['*'] }
    ]
  });
  if (res.canceled || res.filePaths.length === 0) return { imported: 0, failed: [] };

  store().backup('before-import');
  const lib = getLibrary();
  let imported = 0;
  const failed = [];
  for (const fp of res.filePaths) {
    try {
      const raw = fs.readFileSync(fp, 'utf8').replace(/^﻿/, '');
      const song = parseSongFile(raw, path.basename(fp));
      if (!song || !song.sections || song.sections.length === 0) throw new Error('No lyric content found');
      song.id = 'song-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
      // Skip exact-title duplicates
      if (lib.songs.some(s => s.title.toLowerCase() === song.title.toLowerCase())) {
        failed.push({ file: path.basename(fp), reason: 'A song with this title already exists' });
        continue;
      }
      lib.songs.push(song);
      imported++;
    } catch (err) {
      failed.push({ file: path.basename(fp), reason: err.message });
    }
  }
  lib.songs.sort((a, b) => a.title.localeCompare(b.title));
  saveLibrary(lib);
  return { imported, failed };
});

// All song words in one file, for people planning in the browser.
ipcMain.handle('library:songsFile', async () => {
  const lib = getLibrary();
  const res = await dialog.showSaveDialog(controlWin, {
    title: 'Save your songs for the browser planner',
    defaultPath: path.join(app.getPath('documents'), 'Our songs.faithsongs'),
    filters: [{ name: 'FaithScreens songs', extensions: ['faithsongs'] }]
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  try {
    fs.writeFileSync(res.filePath, JSON.stringify(serviceFormat.buildSongsFile(lib)));
    return { ok: true, message: 'Saved ' + lib.songs.length + ' songs to ' + path.basename(res.filePath) + '. Send it only to people in your church, as your song licence allows.' };
  } catch (err) { return { error: err.message }; }
});

// ---------- IPC: media ----------

ipcMain.handle('media:importDialog', async () => {
  const res = await dialog.showOpenDialog(controlWin, {
    title: 'Import backgrounds',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Images & video', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'mp4', 'mov', 'webm', 'm4v'] }
    ]
  });
  if (res.canceled) return [];
  const added = [];
  for (const fp of res.filePaths) {
    added.push(store().importMedia(fp));
  }
  return added;
});

ipcMain.handle('media:list', () => {
  const vids = new Set(['.mp4', '.mov', '.webm', '.m4v']);
  const dir = mediaDir();
  return fs.readdirSync(dir)
    .filter(f => !f.startsWith('.') && fs.statSync(path.join(dir, f)).isFile())
    .map(f => ({ name: f, url: 'wtmedia://' + encodeURIComponent(f), kind: vids.has(path.extname(f).toLowerCase()) ? 'video' : 'image' }));
});

ipcMain.handle('media:delete', (e, name) => {
  return !!store().binMedia(path.basename(name)); // recoverable for 30 days
});

// ---------- IPC: settings ----------

ipcMain.handle('settings:get', () => getSettings());

ipcMain.handle('settings:set', (e, patch) => {
  const current = getSettings();
  const theme = { ...current.theme, ...(patch.theme || {}) };
  theme.stream = { ...current.theme.stream, ...((patch.theme || {}).stream || {}) };
  const displays = { ...current.displays, ...(patch.displays || {}) };
  const displayMeta = { ...current.displayMeta, ...(patch.displayMeta || {}) };
  const remote = { ...current.remote, ...(patch.remote || {}) };
  const po = patch.outputs || {};
  const outputs = {
    main: { ...current.outputs.main, ...(po.main || {}) },
    stage: { ...current.outputs.stage, ...(po.stage || {}) },
    stream: { ...current.outputs.stream, ...(po.stream || {}) }
  };
  if (remote.enabled && !remote.key) remote.key = newKey();
  const backup = { ...current.backup, ...(patch.backup || {}) };
  const next = { ...current, ...patch, theme, displays, displayMeta, remote, backup, outputs };
  store().write('settings.json', next);
  applyRemoteServer(next.remote);
  return next;
});

// ---------- IPC: a service as one file ----------

const SERVICE_FILTER = [{ name: 'FaithScreens service', extensions: ['faithservice'] }];
const newId = (prefix) => prefix + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);

function saveServiceTo(id, out) {
  const service = getServices().services.find(s => s.id === id);
  if (!service) throw new Error('That service could not be found.');
  return serviceFile.exportService({ service, library: getLibrary(), mediaDir: mediaDir(), out, appVersion: app.getVersion() });
}

ipcMain.handle('service:saveFile', async (e, id) => {
  const service = getServices().services.find(s => s.id === id);
  if (!service) return { error: 'That service could not be found.' };
  const safeName = service.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/^\.+/, '').trim() || 'Service';
  const res = await dialog.showSaveDialog(controlWin, {
    title: 'Save this service as a file',
    defaultPath: path.join(app.getPath('documents'), safeName + '.faithservice'),
    filters: SERVICE_FILTER
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  try {
    return { ok: true, file: path.basename(res.filePath), ...await saveServiceTo(id, res.filePath) };
  } catch (err) { return { error: err.message }; }
});

ipcMain.handle('service:openFile', async () => {
  const res = await dialog.showOpenDialog(controlWin, { title: 'Open a service file', properties: ['openFile'], filters: SERVICE_FILTER });
  if (res.canceled || !res.filePaths.length) return { canceled: true };
  const file = res.filePaths[0];
  try {
    const info = await serviceFile.inspect(file);
    let mode = 'both';
    const mine = getServices().services.find(s => s.id === info.id);
    if (mine) {
      const pick = await dialog.showMessageBox(controlWin, {
        type: 'question', buttons: ['Cancel', 'Keep both', 'Replace mine'], defaultId: 1, cancelId: 0,
        message: '"' + mine.name + '" is already on this computer.',
        detail: 'Replacing swaps your running order for the one in the file. Your songs are never overwritten, and a backup is made first.'
      });
      if (pick.response === 0) return { canceled: true };
      if (pick.response === 2) mode = 'replace';
    }
    return { ok: true, ...await serviceFile.importService({ file, mode, store: store(), newId }) };
  } catch (err) { return { error: err.message }; }
});

// ---------- IPC: backups ----------

let copying = false;
async function copyToSecondPlace() {
  const { folder } = getSettings().backup;
  if (!folder || copying) return null;
  copying = true;
  try {
    const r = await store().mirror(folder, require('os').hostname().replace(/\.local$/, ''));
    const s = getSettings();
    s.backup.lastCopy = Date.now();
    store().write('settings.json', s);
    return r;
  } catch (err) {
    notice('The second backup did not finish: ' + err.message);
    return { error: err.message };
  } finally {
    copying = false;
  }
}

ipcMain.handle('backup:list', () => ({ backups: store().list(), ...getSettings().backup }));

ipcMain.handle('backup:now', async () => {
  const id = store().backup('manual');
  const copy = await copyToSecondPlace();
  return { id, copy };
});

ipcMain.handle('backup:chooseFolder', async () => {
  const res = await dialog.showOpenDialog(controlWin, {
    title: 'Choose a second place for backups',
    message: 'A USB drive, or a folder that Google Drive, iCloud or Dropbox keeps in sync.',
    properties: ['openDirectory', 'createDirectory']
  });
  if (res.canceled || !res.filePaths.length) return null;
  const s = getSettings();
  s.backup = { folder: res.filePaths[0], lastCopy: 0 };
  store().write('settings.json', s);
  return copyToSecondPlace();
});

ipcMain.handle('backup:clearFolder', () => {
  const s = getSettings();
  s.backup = { folder: '', lastCopy: 0 };
  store().write('settings.json', s);
});

ipcMain.handle('backup:restore', (e, id) => {
  try {
    store().restore(id);
    applyRemoteServer(getSettings().remote);
    return { ok: true };
  } catch (err) { return { error: err.message }; }
});

// Bring everything over from another computer's backup folder.
ipcMain.handle('backup:restoreFromFolder', async () => {
  const res = await dialog.showOpenDialog(controlWin, {
    title: 'Choose a computer inside "FaithScreens Backup"',
    message: 'Open the "FaithScreens Backup" folder and pick the folder named after the computer.',
    properties: ['openDirectory']
  });
  if (res.canceled || !res.filePaths.length) return { canceled: true };
  const base = res.filePaths[0];
  const backupsDir = path.join(base, 'backups');
  const newest = store().list(backupsDir)[0];
  if (!newest) return { error: 'No FaithScreens backups were found in that folder.' };
  const go = await dialog.showMessageBox(controlWin, {
    type: 'question', buttons: ['Cancel', 'Restore'], defaultId: 0, cancelId: 0,
    message: 'Replace the songs and services on this computer?',
    detail: 'With the backup from ' + new Date(newest.time).toLocaleString() + ' (' + (newest.songs || 0) + ' song' + (newest.songs === 1 ? '' : 's') + ', ' +
      (newest.services || 0) + ' service' + (newest.services === 1 ? '' : 's') + '). What is here now is backed up first, so you can go back.'
  });
  if (go.response !== 1) return { canceled: true };
  try {
    store().restore(newest.id, { backupsDir, mediaDir: path.join(base, 'media') });
    return { ok: true };
  } catch (err) { return { error: err.message }; }
});

// ---------- IPC: Bible ----------

// Translations live in two places: bundled public-domain ones in the app
// (data/bibles) and ones added to this Mac's local library (userData/bibles).
// A local file wins when both exist.
function bibleDirs() {
  return [userDir('bibles'), path.join(__dirname, 'data', 'bibles')];
}

ipcMain.handle('bible:load', (e, id) => {
  const name = path.basename(id || 'kjv') + '.json';
  for (const dir of bibleDirs()) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) continue;
    try {
      // Strip a UTF-8 BOM if present; some published Bible JSON files carry one.
      return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      return null;
    }
  }
  return null;
});

// ESV via Crossway's API (free key from api.esv.org, entered by the user).
ipcMain.handle('bible:esvLookup', async (e, refText) => {
  const key = getSettings().esvApiKey;
  if (!key) return { error: 'No ESV API key saved. Get a free one at api.esv.org and paste it in the Bible tab.' };
  try {
    const url = 'https://api.esv.org/v3/passage/text/?q=' + encodeURIComponent(refText) +
      '&include-passage-references=false&include-footnotes=false&include-headings=false' +
      '&include-short-copyright=false&include-verse-numbers=true&include-first-verse-numbers=true' +
      '&indent-paragraphs=0&indent-poetry=false';
    const res = await httpDownload(url, { Authorization: 'Token ' + key });
    if (res.status === 401 || res.status === 403) return { error: 'The ESV API rejected the key. Check it at api.esv.org.' };
    if (res.status !== 200) return { error: 'ESV lookup failed (HTTP ' + res.status + ').' };
    const data = JSON.parse(res.buffer.toString('utf8'));
    if (!data.passages || !data.passages.length || !data.passages[0]) {
      return { error: 'ESV could not find "' + refText + '". Try a reference like "John 3:16-18".' };
    }
    // Passages arrive as "[16] For God so loved... [17] For God sent..."
    const text = data.passages.join(' ');
    const parts = text.split(/\[(\d+)\]/);
    const verses = [];
    for (let i = 1; i < parts.length; i += 2) {
      const body = parts[i + 1].replace(/\s+/g, ' ').trim();
      if (body) verses.push({ num: parseInt(parts[i], 10), text: body });
    }
    if (!verses.length) return { error: 'Could not read the ESV response for "' + refText + '".' };
    return { reference: data.canonical || refText, verses };
  } catch (err) {
    return { error: 'ESV lookup failed: ' + err.message + '. Check the internet connection.' };
  }
});

ipcMain.handle('bible:list', () => {
  const ids = new Set();
  for (const dir of bibleDirs()) {
    try {
      for (const f of fs.readdirSync(dir)) if (f.endsWith('.json')) ids.add(f.replace('.json', ''));
    } catch {}
  }
  return [...ids];
});

// ---------- IPC: output window ----------

ipcMain.handle('output:isOpen', () => ({ main: !!outputWin, stream: !!streamWin, stage: !!stageWin }));

// Open one output window on demand (used when an output's power chip is
// switched back on after its window was closed).
ipcMain.handle('output:open', (e, which) => {
  if (SCREENSHOT_MODE) return true; // the test harness manages its own windows
  waiting.delete(which);
  if (which === 'main' && !outputWin) openOutputWindow();
  if (which === 'stream' && !streamWin) openStreamWindow();
  if (which === 'stage' && !stageWin) openStageWindow();
  return true;
});

// When something actually goes live, every enabled output opens by itself -
// there is no "open output" step for the operator.
function maybeAutoOpen(state) {
  if (SCREENSHOT_MODE) return;
  if (!state || (state.mode !== 'slide' && state.mode !== 'media')) return;
  const en = state.outputs || {};
  if (en.main !== false && !outputWin && !waiting.has('main')) openOutputWindow();
  if (en.stage !== false && !stageWin && !waiting.has('stage')) openStageWindow();
  if (en.stream !== false && !streamWin && !waiting.has('stream')) openStreamWindow();
}

ipcMain.on('session:save', (e, session) => { lastSession = session; });
ipcMain.handle('session:recover', () => { const s = recoverSession; recoverSession = null; return s; });
// Hands over anything not shown yet; each notice appears once.
ipcMain.handle('app:notices', () => notices.splice(0));

ipcMain.on('output:state', (e, state) => {
  lastOutputState = state;
  maybeAutoOpen(state);
  if (outputWin && !outputWin.isDestroyed()) outputWin.webContents.send('render', state);
  if (streamWin && !streamWin.isDestroyed()) streamWin.webContents.send('render', state);
  if (stageWin && !stageWin.isDestroyed()) stageWin.webContents.send('render', state);
  notifyControl('preview:render', state);
});

ipcMain.handle('displays:info', () => {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  return { count: displays.length, hasExternal: displays.some(d => d.id !== primary.id) };
});

ipcMain.handle('displays:list', () => {
  const primary = screen.getPrimaryDisplay();
  return screen.getAllDisplays().map((d, i) => ({
    id: String(d.id),
    label: 'Display ' + (i + 1) + ' - ' + d.bounds.width + '×' + d.bounds.height +
      (d.id === primary.id ? ' (this screen)' : ''),
    primary: d.id === primary.id,
    meta: displayFingerprint(d)
  }));
});

// What each output would actually use right now, so Settings can show it and
// flag a pinned display that is not currently connected.
ipcMain.handle('displays:resolved', () => {
  const s = getSettings();
  const out = {};
  for (const which of ['main', 'stage', 'stream']) {
    const pref = s.displays[which];
    const r = resolveDisplay(pref, which);
    out[which] = {
      pref,
      mode: r.mode,
      missing: !!r.missing,
      rematched: !!r.rematched,
      id: r.display ? String(r.display.id) : null,
      size: r.display ? r.display.bounds.width + '×' + r.display.bounds.height : null
    };
  }
  return out;
});

// Flash a numbered card on every display so the user can tell them apart.
ipcMain.handle('displays:identify', () => {
  screen.getAllDisplays().forEach((d, i) => {
    const w = new BrowserWindow({
      x: d.bounds.x + 60, y: d.bounds.y + 60, width: 200, height: 150,
      frame: false, alwaysOnTop: true, skipTaskbar: true, focusable: false,
      backgroundColor: '#4f8cff'
    });
    w.loadURL('data:text/html,' + encodeURIComponent(
      '<body style="margin:0;background:#4f8cff;color:#fff;display:flex;align-items:center;justify-content:center;font:800 84px -apple-system,sans-serif;">' + (i + 1) + '</body>'
    ));
    setTimeout(() => { try { w.close(); } catch {} }, 2500);
  });
  return true;
});

// Move an open output to its newly assigned display by recreating it.
ipcMain.handle('output:reopen', (e, which) => {
  if (SCREENSHOT_MODE) return true; // the harness manages its own windows
  const pairs = {
    main: [() => outputWin, openOutputWindow],
    stage: [() => stageWin, openStageWindow],
    stream: [() => streamWin, openStreamWindow]
  };
  const [get, open] = pairs[which] || [];
  if (!get) return false;
  const win = get();
  if (win) {
    suppressCloseNotify[which] = true;
    win.once('closed', () => setTimeout(open, 100));
    win.close();
  } else if (waiting.has(which)) open();
  return true;
});

ipcMain.handle('app:openLibraryFolder', () => {
  shell.showItemInFolder(libraryPath());
});

// ---------- Remote control HTTP API (Stream Deck / Companion / phone) ----------

const http = require('http');
let remoteServer = null;

// Commands are forwarded to the control window, which owns the live state.
function remoteDispatch(cmd, params) {
  notifyControl('remote:command', { cmd, params });
}

function handleRemoteRequest(req, res) {
  const u = new URL(req.url, 'http://localhost');
  const p = u.searchParams;
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  const allowed = authorize({
    address: req.socket.remoteAddress,
    headers: req.headers,
    key: p.get('key') || req.headers['x-faithscreens-key'],
    expected: getSettings().remote.key
  });
  if (!allowed) { send(403, { ok: false, error: 'Add ?key= with the key from Settings > Outputs > Remote control' }); return; }
  const routes = {
    '/v1/next': () => remoteDispatch('next'),
    '/v1/previous': () => remoteDispatch('previous'),
    '/v1/blank': () => remoteDispatch('blank'),
    '/v1/black': () => remoteDispatch('black'),
    '/v1/clear': () => remoteDispatch('clear'),
    '/v1/logo': () => remoteDispatch('logo'),
    '/v1/message': () => remoteDispatch('message', {
      text: p.get('text') || '',
      main: p.get('main') !== '0',
      stage: p.get('stage') !== '0',
      stream: p.get('stream') !== '0'
    }),
    '/v1/message/clear': () => remoteDispatch('messageClear'),
    '/v1/timer/countdown': () => remoteDispatch('timerCountdown', { minutes: parseFloat(p.get('minutes') || '5') }),
    '/v1/timer/elapsed': () => remoteDispatch('timerElapsed'),
    '/v1/timer/clear': () => remoteDispatch('timerClear')
  };
  if (u.pathname === '/v1/status') {
    const s = lastOutputState || {};
    send(200, {
      mode: s.mode || 'clear',
      slide: s.slide ? { label: s.slide.label, lines: s.slide.lines } : null,
      outputs: s.outputs || {},
      message: s.message ? s.message.text : null,
      timer: s.timer || null
    });
    return;
  }
  const fn = routes[u.pathname];
  if (!fn) { send(404, { ok: false, error: 'Unknown endpoint' }); return; }
  fn();
  send(200, { ok: true });
}

function applyRemoteServer(remote) {
  if (remoteServer) {
    try { remoteServer.close(); } catch {}
    remoteServer = null;
  }
  if (!remote || !remote.enabled) return;
  if (!remote.key) { // turned on before keys existed
    const s = getSettings();
    s.remote.key = newKey();
    store().write('settings.json', s);
  }
  remoteServer = http.createServer(handleRemoteRequest);
  remoteServer.on('error', (err) => {
    notifyControl('remote:status', { running: false, error: err.message });
    remoteServer = null;
  });
  const host = remote.lan ? '0.0.0.0' : '127.0.0.1';
  remoteServer.listen(remote.port || 7777, host, () => {
    notifyControl('remote:status', { running: true, host, port: remote.port || 7777, key: getSettings().remote.key });
  });
}

// ---------- IPC: sheet-music notation images ----------

// Pick one notation image (e.g. a system exported from MuseScore) and copy
// it into the media store under notation/<songId>/. Served via wtmedia://.
ipcMain.handle('notation:pick', async (e, songId) => {
  const res = await dialog.showOpenDialog(controlWin, {
    title: 'Choose a sheet-music image',
    message: 'Export the line/system from MuseScore (or crop a public-domain scan) as PNG, JPG, or SVG.',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'svg', 'webp'] }]
  });
  if (res.canceled || !res.filePaths.length) return null;
  const fp = res.filePaths[0];
  const safeSong = String(songId).replace(/[^a-zA-Z0-9_-]/g, '');
  const dir = path.join(mediaDir(), 'notation', safeSong);
  fs.mkdirSync(dir, { recursive: true });
  const name = Date.now().toString(36) + '-' + path.basename(fp);
  fs.copyFileSync(fp, path.join(dir, name));
  return 'wtmedia://' + encodeURIComponent('notation') + '/' + encodeURIComponent(safeSong) + '/' + encodeURIComponent(name);
});

// Remove a rendered slide-deck folder (used when a deck is refreshed, so
// stale page images do not pile up in the media store).
ipcMain.handle('slides:removeFolder', (e, folder) => {
  try {
    const safe = String(folder).replace(/[^a-zA-Z0-9 _.-]/g, '');
    if (!safe) return false;
    const dir = path.join(mediaDir(), safe);
    return dir.startsWith(mediaDir() + path.sep) && !!store().binMedia(safe);
  } catch {
    return false;
  }
});

// ---------- IPC: services ----------

ipcMain.handle('services:get', () => getServices());

ipcMain.handle('services:save', (e, doc) => {
  saveServices(doc);
  return true;
});

// ---------- IPC: WorshipTools migration ----------
// Scan reads WorshipTools Presenter's offline data once and keeps it in
// memory; preview and import then work from that copy.

let wtStore = null; // { presenterDir, accounts, accountId }

ipcMain.handle('wt:scan', async (e, opts) => {
  let dir = opts && opts.dir;
  if (opts && opts.pick) {
    const res = await dialog.showOpenDialog(controlWin, {
      title: 'Choose the WorshipTools Presenter folder',
      message: 'Pick the folder named "Presenter" (from Library/Application Support on a Mac, or AppData/Roaming on Windows, where WorshipTools Presenter runs).',
      properties: ['openDirectory']
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    dir = res.filePaths[0];
  }
  // Test runs point at a copied Presenter folder, never the real one.
  if (!dir) dir = (SCREENSHOT_MODE && process.env.WT_TEST_WT_IMPORT) || wtImport.defaultPresenterDir();
  if (!wtImport.looksLikePresenterDir(dir)) {
    return { notFound: true, dir, error: 'WorshipTools Presenter data was not found on this computer. Open WorshipTools Presenter here once (signed in) so it downloads your account, or choose a copied Presenter folder.' };
  }
  try {
    const res = await wtImport.readPresenterStore(dir);
    if (res.error) return { error: res.error, dir };
    const accounts = wtImport.groupByAccount(res.docs);
    const ids = Object.keys(accounts).sort((a, b) => accounts[b].songs.length - accounts[a].songs.length);
    if (!ids.length || !accounts[ids[0]].songs.length && !accounts[ids[0]].cuelists.length) {
      return { error: 'Presenter is installed but has no songs or services stored yet. Open it once, signed in, and let it finish syncing.', dir };
    }
    wtStore = { presenterDir: dir, accounts, accountId: ids[0] };
    const a = accounts[ids[0]];
    const names = {};
    for (const x of [...a.songs, ...a.cuelists]) {
      const n = x.user && x.user.name;
      if (n) names[n] = (names[n] || 0) + 1;
    }
    const accountName = Object.keys(names).sort((x, y) => names[y] - names[x])[0] || '';
    return { dir, accountName, songs: a.songs.length, services: a.cuelists.length, media: a.media.length };
  } catch (err) {
    return { error: 'Could not read the WorshipTools data: ' + err.message, dir };
  }
});

function wtPlan(opts) {
  return wtImport.buildPlan(wtStore, {
    presenterDir: wtStore.presenterDir,
    accountId: wtStore.accountId,
    since: (opts && opts.since) || '',
    library: getLibrary(),
    services: getServices(),
    mediaDir: mediaDir()
  });
}

ipcMain.handle('wt:preview', (e, opts) => {
  if (!wtStore) return { error: 'Find the WorshipTools data first.' };
  return wtImport.summarize(wtPlan(opts));
});

ipcMain.handle('wt:import', async (e, opts) => {
  if (!wtStore) return { error: 'Find the WorshipTools data first.' };
  try {
    store().backup('before-import');
    return await wtImport.applyPlan(wtPlan(opts), {
      mediaDir: mediaDir(),
      getLibrary,
      saveLibrary,
      getServices,
      saveServices,
      progress: (msg) => notifyControl('wt:progress', msg)
    });
  } catch (err) {
    return { error: 'Import stopped: ' + err.message };
  }
});

// ---------- IPC: slide deck (PDF) import ----------

ipcMain.handle('slides:pick', async () => {
  const res = await dialog.showOpenDialog(controlWin, {
    title: 'Import presentation',
    properties: ['openFile'],
    filters: [
      { name: 'Presentations', extensions: ['pdf', 'pptx', 'ppt', 'key'] },
      { name: 'All files', extensions: ['*'] }
    ]
  });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});

// ---------- Convert PPTX / Keynote to PDF using whatever is installed ----------

function runCmd(cmd, args, env) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 180000, windowsHide: true, env: { ...process.env, ...env } }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().slice(0, 300)));
      else resolve(stdout);
    });
  });
}

function findSoffice() {
  if (process.platform === 'win32') {
    return [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)
      .map(d => path.join(d, 'LibreOffice', 'program', 'soffice.exe')).find(p => fs.existsSync(p));
  }
  return [
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    '/opt/homebrew/bin/soffice',
    '/usr/local/bin/soffice'
  ].find(p => fs.existsSync(p));
}

async function convertToPdf(fp) {
  const ext = path.extname(fp).toLowerCase();
  if (ext === '.pdf') return { pdf: fp };

  const outDir = path.join(app.getPath('temp'), 'wt-presenter-convert-' + Date.now());
  fs.mkdirSync(outDir, { recursive: true });
  const outPdf = path.join(outDir, path.basename(fp, path.extname(fp)) + '.pdf');
  const errors = [];

  // 1. LibreOffice: silent, reads .pptx/.ppt and .key
  const soffice = findSoffice();
  if (soffice) {
    try {
      await runCmd(soffice, ['--headless', '--convert-to', 'pdf', '--outdir', outDir, fp]);
      if (fs.existsSync(outPdf)) return { pdf: outPdf };
      errors.push('LibreOffice produced no PDF');
    } catch (e) { errors.push('LibreOffice: ' + e.message); }
  }

  // 2. Keynote (opens the app briefly): reads .key and .pptx
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  if (fs.existsSync('/Applications/Keynote.app')) {
    try {
      await runCmd('/usr/bin/osascript', ['-e',
        'tell application "Keynote"\n' +
        '  set theDoc to open POSIX file "' + esc(fp) + '"\n' +
        '  export theDoc to POSIX file "' + esc(outPdf) + '" as PDF\n' +
        '  close theDoc saving no\n' +
        'end tell']);
      if (fs.existsSync(outPdf)) return { pdf: outPdf };
      errors.push('Keynote produced no PDF');
    } catch (e) { errors.push('Keynote: ' + e.message); }
  }

  // 3. Microsoft PowerPoint (opens the app briefly)
  if (['.pptx', '.ppt'].includes(ext) && fs.existsSync('/Applications/Microsoft PowerPoint.app')) {
    try {
      await runCmd('/usr/bin/osascript', ['-e',
        'tell application "Microsoft PowerPoint"\n' +
        '  open POSIX file "' + esc(fp) + '"\n' +
        '  save active presentation in POSIX file "' + esc(outPdf) + '" as save as PDF\n' +
        '  close active presentation saving no\n' +
        'end tell']);
      if (fs.existsSync(outPdf)) return { pdf: outPdf };
      errors.push('PowerPoint produced no PDF');
    } catch (e) { errors.push('PowerPoint: ' + e.message); }
  }

  // 4. PowerPoint on Windows, without showing its window. The paths travel as
  // environment variables so nothing in a file name can run as a command.
  if (process.platform === 'win32' && ['.pptx', '.ppt'].includes(ext)) {
    try {
      await runCmd('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "$ErrorActionPreference = 'Stop'\n" +
        '$app = New-Object -ComObject PowerPoint.Application\n' +
        'try {\n' +
        '  $deck = $app.Presentations.Open($env:FS_DECK, -1, 0, 0)\n' +
        '  $deck.SaveAs($env:FS_PDF, 32)\n' +
        '  $deck.Close()\n' +
        '} finally { if ($app.Presentations.Count -eq 0) { $app.Quit() } }'
      ], { FS_DECK: fp, FS_PDF: outPdf });
      if (fs.existsSync(outPdf)) return { pdf: outPdf };
      errors.push('PowerPoint produced no PDF');
    } catch (e) {
      // 80040154 = PowerPoint is not installed; that is not an error to show.
      if (!/80040154/.test(e.message)) errors.push('PowerPoint: ' + e.message);
    }
  }

  if (process.platform === 'win32' && ext === '.key') {
    return { error: 'Keynote files can only be opened on a Mac. Export the deck as PDF in Keynote and import that.' };
  }

  return {
    error: errors.length
      ? 'Could not convert this file (' + errors.join('; ') + '). As a fallback, export it as PDF and import that.'
      : 'No converter found on this computer. Install ' + (process.platform === 'win32' ? '' : 'Keynote, ') + 'PowerPoint or LibreOffice, or export the deck as PDF and import that.'
  };
}

ipcMain.handle('slides:convert', (e, fp) => convertToPdf(fp));

// ---------- Google Slides link import ----------

function httpDownload(url, headers) {
  return new Promise((resolve, reject) => {
    const req = net.request(url); // follows redirects by default
    for (const [k, v] of Object.entries(headers || {})) req.setHeader(k, v);
    req.on('response', (res) => {
      const chunks = [];
      let cd = res.headers['content-disposition'];
      if (Array.isArray(cd)) cd = cd[0];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ buffer: Buffer.concat(chunks), status: res.statusCode, disposition: cd || '' }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

ipcMain.handle('slides:fetchGoogle', async (e, url) => {
  const u = String(url).trim();
  if (/\/d\/e\//.test(u)) {
    return { error: 'That is a "published to the web" link. Use the normal share link instead (Share button, copy link), with access set to "Anyone with the link".' };
  }
  const m = u.match(/presentation\/d\/([A-Za-z0-9_-]{10,})/);
  if (!m) return { error: 'That does not look like a Google Slides link. Copy it from the Share button in Google Slides.' };
  try {
    const res = await httpDownload('https://docs.google.com/presentation/d/' + m[1] + '/export/pdf');
    const isPdf = res.status === 200 && res.buffer.slice(0, 5).toString() === '%PDF-';
    if (!isPdf) {
      return { error: 'Google would not hand over the deck - it is probably not shared publicly. In Google Slides: Share, then set General access to "Anyone with the link" (Viewer), and paste the link again.' };
    }
    // Deck title comes back in the Content-Disposition filename.
    let name = 'Google Slides';
    const fn = res.disposition.match(/filename\*=UTF-8''([^;]+)/) || res.disposition.match(/filename="([^"]+)"/);
    if (fn) {
      try { name = decodeURIComponent(fn[1]).replace(/\.pdf$/i, '').replace(/[+]/g, ' '); } catch {}
    }
    const outDir = path.join(app.getPath('temp'), 'wt-presenter-gslides-' + Date.now());
    fs.mkdirSync(outDir, { recursive: true });
    const pdf = path.join(outDir, 'deck.pdf');
    fs.writeFileSync(pdf, res.buffer);
    return { pdf, name };
  } catch (err) {
    return { error: 'Download failed: ' + err.message + '. Check the internet connection and the link.' };
  }
});

ipcMain.handle('slides:read', (e, fp) => {
  const data = fs.readFileSync(fp);
  return { name: path.basename(fp, path.extname(fp)), data: new Uint8Array(data) };
});

// Save one rendered page (PNG data URL) into media/<folder>/page-N.png
ipcMain.handle('slides:savePage', (e, { folder, index, dataUrl }) => {
  const safe = String(folder).replace(/[^a-zA-Z0-9 _.-]/g, '').trim() || 'slides';
  const dir = path.join(mediaDir(), safe);
  fs.mkdirSync(dir, { recursive: true });
  const b64 = String(dataUrl).replace(/^data:image\/png;base64,/, '');
  const file = 'page-' + String(index).padStart(2, '0') + '.png';
  fs.writeFileSync(path.join(dir, file), Buffer.from(b64, 'base64'));
  return 'wtmedia://' + encodeURIComponent(safe) + '/' + file;
});

// ---------- Dev: WorshipTools import test ----------

async function runWtImportTest(outDir, snap, wait) {
  const js = (code) => controlWin.webContents.executeJavaScript(code);
  const until = async (code, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await js(code)) return true; await wait(500); }
    return false;
  };
  const result = {};
  await js(`document.querySelector('[data-tab="settings"]').click(); document.querySelector('[data-sub="import"]').click();`);
  await wait(300);
  await snap(controlWin, 'wt-import-empty.png');
  await js(`document.getElementById('wt-scan').click()`);
  result.previewShown = await until(`document.getElementById('wt-stats').textContent.length > 0`, 120000);
  result.status = await js(`document.getElementById('wt-status').textContent`);
  result.preview = await js(`document.getElementById('wt-stats').innerText`);
  await snap(controlWin, 'wt-import-preview.png');
  const t0 = Date.now();
  await js(`document.getElementById('wt-go').click()`);
  result.finished = await until(`document.getElementById('wt-report').textContent.includes('Import finished')`, 600000);
  result.seconds = Math.round((Date.now() - t0) / 1000);
  result.report = await js(`document.getElementById('wt-report').innerText`);
  result.missingShown = await js(`document.querySelectorAll('.wt-missing-list div').length`);
  await snap(controlWin, 'wt-import-done.png');
  result.after = await js(`(async () => {
    const lib = await window.api.getLibrary();
    const doc = await window.api.getServices();
    const wtSongs = lib.songs.filter(s => String(s.id).startsWith('wt-'));
    const wtSvcs = doc.services.filter(s => String(s.id).startsWith('wt-svc-'));
    const types = {};
    for (const s of wtSvcs) for (const it of s.items) types[it.type] = (types[it.type] || 0) + 1;
    const arranged = wtSongs.find(s => s.arrangements && s.arrangements.length > 1);
    const brokenSongRefs = wtSvcs.flatMap(s => s.items).filter(it => it.type === 'song' && !lib.songs.some(x => x.id === it.songId)).length;
    const slideDecks = wtSvcs.flatMap(s => s.items).filter(it => it.type === 'slides');
    const media = await window.api.listMedia();
    return {
      songs: lib.songs.length, wtSongs: wtSongs.length, services: doc.services.length, wtServices: wtSvcs.length,
      itemTypes: types, brokenSongRefs,
      slideDecks: slideDecks.length, slideDecksWithPages: slideDecks.filter(d => d.pages && d.pages.length).length,
      songsWithBackground: wtSongs.filter(s => s.background).length,
      mediaInMainList: media.length,
      arrangedExample: arranged ? { title: arranged.title, arrangements: arranged.arrangements.map(a => a.name + ': ' + a.order.join(' > ')), deckSlides: (currentArrangement = arranged.defaultArrangement || null, songToDeck(arranged).length) } : null,
      newestService: (() => { const s = doc.services.find(x => x.id === currentServiceId); return s ? { name: s.name, date: s.date, items: s.items.map(i => i.type + ': ' + (i.title || i.name || '')) } : null; })()
    };
  })()`);
  // Open the newest service's first song so the deck shows real slides.
  await js(`(async () => {
    document.querySelector('[data-tab="service"]').click();
    const s = servicesDoc.services.find(x => x.id === currentServiceId);
    const it = s && s.items.find(i => i.type === 'song');
    if (it) await openServiceItem(it);
  })()`);
  await wait(800);
  await snap(controlWin, 'wt-import-service.png');
  result.deckAfterOpen = await js(`deck.slice(0, 6).map(d => d.label + ': ' + (d.lines || []).join(' / '))`);
  result.thumbLayout = await js(`(() => {
    const st = document.querySelector('.sc-stage'); const g = document.getElementById('slide-grid'); const card = document.querySelector('.slide-card');
    const cs = getComputedStyle(st);
    return { stage: st.getBoundingClientRect().height, stageW: st.getBoundingClientRect().width, card: card.getBoundingClientRect().height, aspect: cs.aspectRatio, gridRows: getComputedStyle(g).gridTemplateRows.slice(0, 80), gridH: g.getBoundingClientRect().height, gridDisplay: getComputedStyle(g).display, textColor: getComputedStyle(document.querySelector('.sc-text')).color };
  })()`);
  // A second run must not duplicate anything.
  await js(`document.querySelector('[data-tab="settings"]').click(); document.querySelector('[data-sub="import"]').click(); document.getElementById('wt-scan').click()`);
  await wait(1000);
  await until(`!document.getElementById('wt-status').textContent.startsWith('Reading')`, 120000);
  result.secondPreview = await js(`document.getElementById('wt-stats').innerText`);
  fs.writeFileSync(path.join(outDir, 'wt-import-test.json'), JSON.stringify(result, null, 2));
}

// ---------- Dev: crash, unplug and remote-access test (WT_TEST=safety) ----------

async function runSafetyTest() {
  const outDir = process.env.WT_SCREENSHOT;
  fs.mkdirSync(outDir, { recursive: true });
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const js = (win, code) => win.webContents.executeJavaScript(code);
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await fn()) return true; } catch {} await wait(100); } return false; };
  const r = {};
  try {
    r.appStarted = await until(() => js(controlWin, `window.appReady === true`), 20000);
    outputWin = new BrowserWindow({ width: 1280, height: 720, show: false,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false } });
    trackOutput('main', outputWin, null);
    outputWin.on('closed', () => { outputWin = null; });
    outputWin.webContents.on('did-finish-load', () => outputWin.webContents.send('render', lastOutputState));
    outputWin.loadFile(path.join(__dirname, 'src', 'output', 'output.html'));
    r.staysAwake = awakeId != null && powerSaveBlocker.isStarted(awakeId);
    await js(controlWin, `(async () => {
      svcNew(); svcAddItem({ type: 'song', songId: library.songs[1].id, title: library.songs[1].title });
      await openServiceItem(currentService().items[0]); goLive(1); })()`);
    const onScreen = () => js(outputWin, `document.getElementById('text-layer').classList.contains('hidden') ? '' : document.getElementById('slide-text').innerText`);
    // Settled: the same text twice in a row, past the fade.
    const settled = async () => { const a = await onScreen(); await wait(300); return !!a && a === await onScreen(); };
    r.slideReachedScreen = await until(settled, 15000);
    const before = await onScreen();
    r.textFullyVisible = await until(() => js(outputWin, `getComputedStyle(document.getElementById('text-layer')).opacity === '1'`), 5000);
    // The live picture keeps its shape in the smallest window allowed.
    const size = controlWin.getSize();
    controlWin.setSize(1080, 640);
    await wait(400);
    r.previewKeepsShape = await js(controlWin, `(() => { const b = document.getElementById('preview-frame').getBoundingClientRect(); return Math.abs(b.width / b.height - 16 / 9) < 0.05; })()`);
    fs.writeFileSync(path.join(outDir, 'safety-small-window.png'), (await controlWin.webContents.capturePage()).toPNG());
    controlWin.setSize(...size);

    // Operator window crashes: the audience must not notice.
    controlWin.webContents.forcefullyCrashRenderer();
    await wait(300);
    const during = await onScreen();
    r.audienceKeptDuringCrash = !!before && during === before;
    await until(() => js(controlWin, `window.appReady === true && document.querySelectorAll('.notice').length > 0`), 20000);
    await wait(500);
    const after = await onScreen();
    r.audienceKeptAfterReload = after === before;
    r.audienceText = { before, during, after };
    r.operatorBackOnSlide = await js(controlWin, `liveIndex === 1 && mode === 'slide' && !!selectedServiceItemId`);
    await js(controlWin, `nextSlide()`);
    await wait(700);
    r.nextStillWorks = !!(await onScreen()) && (await onScreen()) !== before;
    fs.writeFileSync(path.join(outDir, 'safety-recovered.png'), (await controlWin.webContents.capturePage()).toPNG());

    // Projector window crashes: it reloads onto the same slide.
    const live = await onScreen();
    outputWin.webContents.forcefullyCrashRenderer();
    await wait(300);
    r.projectorRecovered = await until(async () => (await onScreen()) === live, 8000);

    // Remote control.
    await js(controlWin, `window.api.setSettings({ remote: { enabled: true, lan: false, port: 7798 } })`);
    await wait(500);
    const hit = (p, headers) => new Promise(res => http.get({ host: '127.0.0.1', port: 7798, path: p, headers }, x => { x.resume(); res(x.statusCode); }).on('error', e => res(e.message)));
    r.remoteLocal = await hit('/v1/status');
    r.remoteFromWebPage = await hit('/v1/black', { 'Sec-Fetch-Site': 'cross-site' });

    // Backups screen, and undoing a mistake through it.
    await js(controlWin, `(async () => { await window.api.backupNow(); servicesDoc.services = []; await saveServicesDoc(); })()`);
    const emptied = getServices().services.length;
    await js(controlWin, `document.querySelector('[data-tab="settings"]').click(); document.querySelector('[data-sub="backups"]').click();`);
    await wait(500);
    fs.writeFileSync(path.join(outDir, 'safety-backups.png'), (await controlWin.webContents.capturePage()).toPNG());
    const good = store().list().find(b => b.reason === 'manual');
    await js(controlWin, `window.api.restoreBackup(${JSON.stringify(good.id)})`);
    r.restoredThroughApp = emptied === 0 && getServices().services.length === 1;

    // A service saved as a file and opened again as a second copy.
    const shared = path.join(outDir, 'test.faithservice');
    const saved = await saveServiceTo(getServices().services[0].id, shared);
    const opened = await serviceFile.importService({ file: shared, mode: 'both', store: store(), newId });
    await js(controlWin, `(async () => { await showOpenedService(${JSON.stringify(opened)}); document.querySelector('[data-tab="service"]').click(); })()`);
    await wait(400);
    r.serviceFileWorks = saved.songs === 1 && opened.songsReused === 1 && getServices().services.length === 2 &&
      await js(controlWin, `currentServiceId === ${JSON.stringify(opened.serviceId)} && document.querySelectorAll('.svc-item').length === 1`);
    fs.writeFileSync(path.join(outDir, 'safety-service-file.png'), (await controlWin.webContents.capturePage()).toPNG());

    // Projector unplugged: its window closes instead of covering the operator.
    placed.main = 999000111;
    onDisplaysChanged();
    r.unpluggedOutputClosed = await until(() => !outputWin && waiting.has('main'), 4000);
    r.sleepAllowedAgain = awakeId == null;
    r.powerChipStaysOn = await js(controlWin, `outputsEnabled.main === true`);
  } catch (err) { r.error = String(err.stack || err); }
  fs.writeFileSync(path.join(outDir, 'safety-test.json'), JSON.stringify(r, null, 2));
  app.exit(0);
}

// ---------- Dev: headless UI screenshots (WT_SCREENSHOT=<outdir>) ----------

async function runScreenshotMode() {
  const outDir = process.env.WT_SCREENSHOT;
  fs.mkdirSync(outDir, { recursive: true }); // the folder may not exist yet
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const snap = async (win, name) => {
    if (!win || win.isDestroyed()) return;
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, name), img.toPNG());
  };
  try {
    await new Promise(r => controlWin.webContents.once('did-finish-load', r));
    await wait(1200);
    await snap(controlWin, 'control-start.png');

    // Everything the app restored from disk at startup. Running the suite a
    // second time without clearing the data folder shows what survives a
    // quit, so this is the restart test.
    const bootState = await controlWin.webContents.executeJavaScript(`
      (async () => {
        const s = await window.api.getSettings();
        const svcDoc = await window.api.getServices();
        const lib = await window.api.getLibrary();
        const arranged = lib.songs.find(x => x.arrangements && x.arrangements.length);
        return {
          displays: s.displays,
          displayMetaMain: s.displayMeta && s.displayMeta.main,
          captionMain: s.outputs.main.caption,
          captionStream: s.outputs.stream.caption + ' / ' + s.outputs.stream.customCaption,
          notation: [s.outputs.main.showNotation, s.outputs.stage.showNotation, s.outputs.stream.showNotation],
          streamBg: s.theme.stream.bgColor,
          transition: s.theme.transition,
          logo: s.theme.logo ? s.theme.logo.name : null,
          watermarkMain: s.outputs.main.watermark ? s.outputs.main.watermark.name : null,
          remote: s.remote,
          lastServiceId: s.lastServiceId,
          openedServiceId: currentServiceId,
          lastBibleId: s.lastBibleId,
          bibleInUse: bibleId,
          services: svcDoc.services.map(x => ({ name: x.name, items: x.items.map(i => i.type) })),
          songCount: lib.songs.length,
          arrangement: arranged ? { title: arranged.title, orders: arranged.arrangements, usedByDefault: arranged.defaultArrangement } : null,
          songWithBackground: (lib.songs.find(x => x.background) || {}).title || null,
          songWithNotation: (lib.songs.find(x => x.notation && Object.keys(x.notation).length) || {}).title || null
        };
      })()`);
    fs.writeFileSync(path.join(outDir, 'boot-state.json'), JSON.stringify(bootState, null, 2));

    // WorshipTools import (WT_TEST_WT_IMPORT=<copied Presenter folder>): runs
    // on its own and exits, since it needs a copy of a real Presenter folder.
    if (process.env.WT_TEST_WT_IMPORT) {
      await runWtImportTest(outDir, snap, wait);
      app.exit(0);
      return;
    }

    // Select the first song and put its second slide live.
    await controlWin.webContents.executeJavaScript(`
      (async () => {
        document.querySelectorAll('.song-item')[0]?.click();
        await new Promise(r => setTimeout(r, 300));
        document.querySelectorAll('.slide-card')[1]?.click();
      })()`);
    await wait(600);
    await snap(controlWin, 'control-live.png');

    // Bible lookup.
    await controlWin.webContents.executeJavaScript(`
      (async () => {
        document.querySelector('[data-tab="bible"]').click();
        document.getElementById('bible-ref').value = 'John 3:16-18';
        document.getElementById('btn-bible-go').click();
        await new Promise(r => setTimeout(r, 300));
        document.querySelectorAll('.slide-card')[0]?.click();
      })()`);
    await wait(600);
    await snap(controlWin, 'control-bible.png');

    // Output window with the current live state.
    outputWin = new BrowserWindow({
      width: 1280, height: 720, show: false,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
    });
    outputWin.loadFile(path.join(__dirname, 'src', 'output', 'output.html'));
    await new Promise(r => outputWin.webContents.once('did-finish-load', r));
    outputWin.webContents.send('render', lastOutputState);
    await wait(800);
    await snap(outputWin, 'output.png');

    // Stream lower-thirds window with the same state.
    streamWin = new BrowserWindow({
      width: 1280, height: 720, show: false,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
    });
    streamWin.loadFile(path.join(__dirname, 'src', 'output', 'stream.html'));
    await new Promise(r => streamWin.webContents.once('did-finish-load', r));
    streamWin.webContents.send('render', lastOutputState);
    await wait(600);
    await snap(streamWin, 'stream.png');

    // Stage display: live state, then with the main screen blanked.
    stageWin = new BrowserWindow({
      width: 1280, height: 720, show: false,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
    });
    stageWin.loadFile(path.join(__dirname, 'src', 'output', 'stage.html'));
    await new Promise(r => stageWin.webContents.once('did-finish-load', r));
    stageWin.webContents.send('render', lastOutputState);
    await wait(600);
    await snap(stageWin, 'stage.png');
    stageWin.webContents.send('render', { ...lastOutputState, mode: 'blank' });
    await wait(400);
    await snap(stageWin, 'stage-blanked.png');

    // Ensure a media item exists, then play it via the real UI so the state
    // flows through IPC to every open output window.
    const mFiles = fs.readdirSync(mediaDir()).filter(f => !f.startsWith('.'));
    if (mFiles.length === 0) {
      const sample = path.join(__dirname, 'assets', 'Sample Gradient.png');
      if (fs.existsSync(sample)) fs.copyFileSync(sample, path.join(mediaDir(), 'Sample Gradient.png'));
    }
    await controlWin.webContents.executeJavaScript(`
      (async () => {
        document.querySelector('[data-tab="settings"]').click();
        document.querySelector('[data-sub="media"]').click();
        await new Promise(r => setTimeout(r, 400));
        document.querySelector('.media-tile .play')?.click();
      })()`);
    await wait(700);
    await snap(controlWin, 'control-media.png');
    await snap(outputWin, 'output-media.png');
    await snap(streamWin, 'stream-media.png');
    await snap(stageWin, 'stage-media.png');

    // Show a message to main + stage + stream.
    await controlWin.webContents.executeJavaScript(`
      (() => {
        document.getElementById('msg-text').value = 'Parents: please come to the nursery';
        document.getElementById('msg-t-stream').checked = true;
        document.getElementById('msg-show').click();
      })()`);
    await wait(500);
    await snap(outputWin, 'output-message.png');
    await snap(stageWin, 'stage-message.png');

    // Turn the stream output off via its power toggle.
    await controlWin.webContents.executeJavaScript(`document.getElementById('pw-stream').click()`);
    await wait(400);
    await snap(streamWin, 'stream-off.png');
    await snap(controlWin, 'control-final.png');

    // Build a service: song + scripture + media + imported PDF slides.
    const testPdf = process.env.WT_TEST_PDF;
    await controlWin.webContents.executeJavaScript(`
      (async () => {
        document.getElementById('msg-clear').click();
        document.querySelector('[data-tab="service"]').click();
        svcNew();
        const song = library.songs[0];
        if (song) svcAddItem({ type: 'song', songId: song.id, title: song.title });
        svcAddItem({ type: 'scripture', ref: 'Psalm 23:1-3', translation: bibleId });
        const media = await window.api.listMedia();
        if (media[0]) svcAddItem({ type: 'media', name: media[0].name, url: media[0].url, kind: media[0].kind });
        ${testPdf ? 'await importSlidesFromPath(' + JSON.stringify(testPdf) + ', null, { kind: "file", path: ' + JSON.stringify(testPdf) + ' });' : ''}
      })()`);
    await wait(2000);
    await snap(controlWin, 'control-service.png');

    // Refreshing a slide deck re-renders it from its source.
    if (testPdf) {
      const slidesRefresh = await controlWin.webContents.executeJavaScript(`
        (async () => {
          const item = currentService().items.find(i => i.type === 'slides');
          if (!item) return { skipped: true };
          const before = { folder: item.folder, pages: item.pages.length, source: item.source && item.source.kind };
          await refreshSlidesItem(item);
          const loads = await new Promise(r => {
            const img = new Image();
            img.onload = () => r(true); img.onerror = () => r(false);
            img.src = item.pages[0];
          });
          return {
            source: before.source,
            pagesBefore: before.pages,
            pagesAfter: item.pages.length,
            newFolder: before.folder !== item.folder,
            firstPageLoads: loads
          };
        })()`);
      fs.writeFileSync(path.join(outDir, 'slides-refresh-test.json'), JSON.stringify(slidesRefresh, null, 2));
    }

    // Song orders, text slides, quick find, and the audience countdown.
    await controlWin.webContents.executeJavaScript(`
      (async () => {
        svcAddItem({ type: 'text', title: 'Welcome', body: 'Welcome to our church' + String.fromCharCode(10,10) + 'Connect card in the foyer' });
        const song = library.songs.find(s => s.sections.some(x => x.label === 'Chorus')) || library.songs[0];
        const labels = [...new Set(song.sections.map(x => x.label))];
        song.arrangements = [{ name: 'Sunday', order: [labels[0], labels[1] || labels[0], labels[2] || labels[0], labels[1] || labels[0]] }];
        song.defaultArrangement = 'Sunday';
        await window.api.saveSong(song);
        await refreshLibrary();
        document.querySelector('[data-tab="songs"]').click();
        selectSong(library.songs.find(s => s.id === song.id));
      })()`);
    await wait(700);
    await snap(controlWin, 'control-arrangement.png');

    await controlWin.webContents.executeJavaScript(`document.getElementById('arr-edit').click()`);
    await wait(400);
    await snap(controlWin, 'control-order-editor.png');
    await controlWin.webContents.executeJavaScript(`document.getElementById('arr-cancel').click()`);

    await controlWin.webContents.executeJavaScript(`
      (() => {
        openQuickFind();
        const i = document.getElementById('picker-input');
        i.value = 'wel';
        i.dispatchEvent(new Event('input'));
      })()`);
    await wait(400);
    await snap(controlWin, 'control-quickfind.png');
    await controlWin.webContents.executeJavaScript(`document.getElementById('picker-cancel').click()`);

    // Countdown on the audience screen (pre-service), then with lyrics live.
    await controlWin.webContents.executeJavaScript(`
      (() => {
        document.getElementById('timer-t-main').checked = true;
        document.getElementById('timer-label').value = 'Service starts in';
        document.getElementById('timer-input').value = '5';
        document.getElementById('timer-start').click();
        mode = 'clear'; liveIndex = -1; pushState();
      })()`);
    await wait(800);
    await snap(outputWin, 'output-countdown.png');
    await controlWin.webContents.executeJavaScript(`
      (() => { document.querySelectorAll('.slide-card')[0].click(); })()`);
    await wait(700);
    await snap(outputWin, 'output-countdown-live.png');
    await controlWin.webContents.executeJavaScript(`document.getElementById('timer-clear').click()`);

    // Open the slides item and put page 1 live.
    await controlWin.webContents.executeJavaScript(`
      (async () => {
        const svc = currentService();
        const slides = svc && svc.items.find(i => i.type === 'slides');
        if (slides) await openServiceItem(slides);
        await new Promise(r => setTimeout(r, 400));
        document.querySelectorAll('.slide-card')[0]?.click();
      })()`);
    await wait(800);
    await snap(controlWin, 'control-slides.png');
    await snap(outputWin, 'output-slides.png');

    // PPTX conversion through the app's own pipeline.
    const testPptx = process.env.WT_TEST_PPTX;
    if (testPptx) {
      await controlWin.webContents.executeJavaScript(`
        (async () => {
          const res = await window.api.convertSlides(${JSON.stringify(testPptx)});
          if (res.error) throw new Error(res.error);
          await importSlidesFromPath(res.pdf, 'Welcome Loop (from PPTX)');
        })()`);
      await wait(1500);
      await snap(controlWin, 'control-pptx.png');
    }

    // The + Slides picker (file or Google Slides link).
    await controlWin.webContents.executeJavaScript(`document.getElementById('svc-add-slides').click()`);
    await wait(300);
    await snap(controlWin, 'control-addslides.png');
    await controlWin.webContents.executeJavaScript(`document.getElementById('picker-cancel').click()`);

    // Google Slides link handling: a private/nonexistent deck and a bad link
    // must both come back as clean error messages.
    const g1 = await controlWin.webContents.executeJavaScript(
      `window.api.fetchGoogleSlides('https://docs.google.com/presentation/d/AAAAAAAAAAAAAAAAAAAAAAAAAAA/edit')`);
    const g2 = await controlWin.webContents.executeJavaScript(
      `window.api.fetchGoogleSlides('https://example.com/not-slides')`);
    fs.writeFileSync(path.join(outDir, 'google-test.json'), JSON.stringify({ g1, g2 }, null, 2));

    // Auto-advance: Next past the end of a service item must flow into the
    // next item; Prev at the start must step back.
    const adv = await controlWin.webContents.executeJavaScript(`
      (async () => {
        const svc = currentService();
        await openServiceItem(svc.items[0]);       // song
        goLive(deck.length - 1);                   // its last slide
        const before = document.getElementById('deck-title').textContent;
        nextSlide();                               // -> item 2 (scripture), slide 1
        await new Promise(r => setTimeout(r, 700));
        const after = document.getElementById('deck-title').textContent;
        const afterIndex = liveIndex;
        prevSlide();                               // back -> item 1, last slide
        await new Promise(r => setTimeout(r, 700));
        const back = document.getElementById('deck-title').textContent;
        const backIndex = liveIndex;
        // A song opened from the Songs tab must NOT advance into the service.
        document.querySelectorAll('.song-item')[0]?.click();
        await new Promise(r => setTimeout(r, 300));
        goLive(deck.length - 1);
        const directTitle = document.getElementById('deck-title').textContent;
        nextSlide();
        await new Promise(r => setTimeout(r, 700));
        const directAfter = document.getElementById('deck-title').textContent;
        return { before, after, afterIndex, back, backIndex, directStaysPut: directTitle === directAfter };
      })()`);
    fs.writeFileSync(path.join(outDir, 'autoadvance-test.json'), JSON.stringify(adv, null, 2));

    // Notation: attach a sheet-music image to a song section and confirm it
    // renders on main, stage, and stream.
    const testNotation = process.env.WT_TEST_NOTATION;
    if (testNotation) {
      const nDir = path.join(mediaDir(), 'notation', 'testsong');
      fs.mkdirSync(nDir, { recursive: true });
      fs.copyFileSync(testNotation, path.join(nDir, 'line1.png'));
      await controlWin.webContents.executeJavaScript(`
        (async () => {
          document.querySelectorAll('.song-item')[0]?.click();
          await new Promise(r => setTimeout(r, 250));
          currentSong.notation = { 'Verse 1': 'wtmedia://notation/testsong/line1.png' };
          await window.api.saveSong(currentSong);
          deck = songToDeck(currentSong);
          renderDeck();
          outputsEnabled.stream = true; // earlier flow powered it off
          syncPowerChips();
          goLive(0);
        })()`);
      await wait(900);
      await snap(outputWin, 'output-notation.png');
      await snap(stageWin, 'stage-notation.png');
      await snap(streamWin, 'stream-notation.png');
      await controlWin.webContents.executeJavaScript(`
        (async () => {
          delete currentSong.notation;
          await window.api.saveSong(currentSong);
        })()`);
    }

    // Offline ESV from the local library: it must list as "ESV" (not online)
    // and resolve verses, with omitted verses skipped.
    if (process.env.WT_TEST_ESV) {
      const esvTest = await controlWin.webContents.executeJavaScript(`
        (async () => {
          document.querySelector('[data-tab="bible"]').click();
          const sel = document.getElementById('bible-translation');
          const label = [...sel.options].find(o => o.value === 'esv')?.textContent;
          sel.value = 'esv';
          await sel.onchange();
          document.getElementById('bible-ref').value = 'John 3:16-17';
          await bibleGo();
          const john = deck.map(s => s.lines[0]);
          const caption = deck[0] && deck[0].meta.reference;
          document.getElementById('bible-ref').value = 'Matthew 17:20-22';
          await bibleGo();
          const matt = deck.map(s => s.label);
          document.getElementById('bible-ref').value = 'Psalm 23';
          await bibleGo();
          return { label, online: esvOnline, keyRowHidden: document.getElementById('esv-key-row').style.display === 'none', john, caption, matt, psalm23Slides: deck.length };
        })()`);
      fs.writeFileSync(path.join(outDir, 'esv-test.json'), JSON.stringify(esvTest, null, 2));
      await snap(controlWin, 'control-esv.png');
    }

    // Per-song background: set one, confirm it drives the live state, then
    // clear it and confirm the global default returns.
    const bgTest = await controlWin.webContents.executeJavaScript(`
      (async () => {
        const media = await window.api.listMedia();
        document.querySelectorAll('.song-item')[0]?.click();
        await new Promise(r => setTimeout(r, 250));
        currentSong.background = { type: media[0].kind, value: media[0].name, url: media[0].url };
        await window.api.saveSong(currentSong);
        document.querySelectorAll('.slide-card')[0]?.click();
        await new Promise(r => setTimeout(r, 250));
        const withBg = buildState().background.url === media[0].url;
        delete currentSong.background;
        await window.api.saveSong(currentSong);
        document.querySelectorAll('.song-item')[0]?.click();
        await new Promise(r => setTimeout(r, 250));
        const cleared = !buildState().background.url;
        return { withBg, cleared };
      })()`);
    fs.writeFileSync(path.join(outDir, 'songbg-test.json'), JSON.stringify(bgTest));

    // Remote control API + timer + logo + watermark.
    await controlWin.webContents.executeJavaScript(
      `window.api.setSettings({ remote: { enabled: true, lan: false, port: 7799 } })`);
    await wait(500);
    const hit = (p) => new Promise((resolve) => {
      http.get('http://127.0.0.1:7799' + p, (r) => {
        let d = ''; r.on('data', c => d += c); r.on('end', () => resolve({ code: r.statusCode, body: d }));
      }).on('error', (e) => resolve({ error: e.message }));
    });
    await controlWin.webContents.executeJavaScript(`
      (async () => {
        document.querySelectorAll('.song-item')[0]?.click();
        await new Promise(r => setTimeout(r, 250));
        goLive(0);
      })()`);
    await wait(400);
    const remoteRes = {};
    remoteRes.next = await hit('/v1/next');
    await wait(400);
    remoteRes.status = await hit('/v1/status');
    remoteRes.timer = await hit('/v1/timer/countdown?minutes=4');
    await wait(700);
    await snap(stageWin, 'stage-timer.png');
    fs.writeFileSync(path.join(outDir, 'remote-test.json'), JSON.stringify(remoteRes, null, 2));

    await controlWin.webContents.executeJavaScript(`
      (async () => {
        const media = await window.api.listMedia();
        settings = await window.api.setSettings({
          theme: { logo: { url: media[0].url, name: media[0].name } },
          outputs: { main: { watermark: { url: media[0].url, name: media[0].name } } }
        });
        toggleLogo();
      })()`);
    await wait(600);
    await snap(outputWin, 'output-logo.png');
    await controlWin.webContents.executeJavaScript(`(() => { toggleLogo(); goLive(0); })()`);
    await wait(500);
    await snap(outputWin, 'output-watermark.png');

    // Outputs settings panel + a custom lower-third caption on the stream.
    await controlWin.webContents.executeJavaScript(`
      document.querySelector('[data-tab="settings"]').click();
      document.querySelector('[data-sub="outputs"]').click();`);
    await wait(400);
    await snap(controlWin, 'control-outputs.png');
    await controlWin.webContents.executeJavaScript(`
      (async () => {
        document.getElementById('pw-stream').click(); // power the stream back on
        const dsel = document.getElementById('disp-main');
        const realOpt = [...dsel.options].find(o => !['auto', 'window'].includes(o.value));
        if (realOpt) { dsel.value = realOpt.value; dsel.dispatchEvent(new Event('change')); }
        document.getElementById('cap-stream').value = 'custom';
        document.getElementById('cap-stream').dispatchEvent(new Event('change'));
        document.getElementById('cap-stream-custom').value = 'Sunday Worship • 9AM';
        document.getElementById('cap-stream-custom').dispatchEvent(new Event('input'));
        await new Promise(r => setTimeout(r, 300));
        document.querySelectorAll('.song-item')[0]?.click();
        await new Promise(r => setTimeout(r, 300));
        document.querySelectorAll('.slide-card')[0]?.click();
      })()`);
    await wait(900);
    await snap(streamWin, 'stream-caption.png');
    // macOS can hand out a different display id after a reboot or a cable
    // swap. The saved fingerprint has to find the same screen anyway.
    const rematch = await controlWin.webContents.executeJavaScript(`
      (async () => {
        const list = await window.api.listDisplays();
        const real = list[0];
        await window.api.setSettings({ displays: { main: '999000111' }, displayMeta: { main: real.meta } });
        const resolved = await window.api.resolvedDisplays();
        const after = await window.api.getSettings();
        return {
          expectedId: real.id,
          resolvedId: resolved.main.id,
          rematched: resolved.main.rematched,
          idHealedInSettings: after.displays.main
        };
      })()`);
    fs.writeFileSync(path.join(outDir, 'display-rematch-test.json'), JSON.stringify(rematch, null, 2));
  } catch (err) {
    fs.writeFileSync(path.join(outDir, 'screenshot-error.txt'), String(err && err.stack || err));
  }
  // Harness shutdown: app.exit() skips the quit lifecycle entirely - the
  // graceful path can wedge on hidden-window close negotiation, and nothing
  // here needs saving.
  app.exit(0);
}
