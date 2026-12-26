const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Library
  getLibrary: () => ipcRenderer.invoke('library:get'),
  saveSong: (song) => ipcRenderer.invoke('library:saveSong', song),
  deleteSong: (id) => ipcRenderer.invoke('library:deleteSong', id),
  songsFile: () => ipcRenderer.invoke('library:songsFile'),
  importSongs: () => ipcRenderer.invoke('library:importDialog'),

  // Media
  importMedia: () => ipcRenderer.invoke('media:importDialog'),
  listMedia: () => ipcRenderer.invoke('media:list'),
  deleteMedia: (name) => ipcRenderer.invoke('media:delete', name),

  // Settings
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),

  // Bible
  loadBible: (id) => ipcRenderer.invoke('bible:load', id),
  listBibles: () => ipcRenderer.invoke('bible:list'),
  esvLookup: (ref) => ipcRenderer.invoke('bible:esvLookup', ref),

  // Output windows (auto-open on the first live push; this reopens a closed one)
  openOutput: (which) => ipcRenderer.invoke('output:open', which),
  outputIsOpen: () => ipcRenderer.invoke('output:isOpen'),

  // Services
  getServices: () => ipcRenderer.invoke('services:get'),
  saveServices: (doc) => ipcRenderer.invoke('services:save', doc),
  saveServiceFile: (id) => ipcRenderer.invoke('service:saveFile', id),
  openServiceFile: () => ipcRenderer.invoke('service:openFile'),

  // Sheet-music notation
  pickNotation: (songId) => ipcRenderer.invoke('notation:pick', songId),

  // Slide deck (PDF) import
  pickSlidesPdf: () => ipcRenderer.invoke('slides:pick'),
  readSlidesPdf: (fp) => ipcRenderer.invoke('slides:read', fp),
  saveSlidePage: (payload) => ipcRenderer.invoke('slides:savePage', payload),
  convertSlides: (fp) => ipcRenderer.invoke('slides:convert', fp),
  fetchGoogleSlides: (url) => ipcRenderer.invoke('slides:fetchGoogle', url),
  removeSlidesFolder: (folder) => ipcRenderer.invoke('slides:removeFolder', folder),
  sendOutputState: (state) => ipcRenderer.send('output:state', state),
  displaysInfo: () => ipcRenderer.invoke('displays:info'),
  listDisplays: () => ipcRenderer.invoke('displays:list'),
  resolvedDisplays: () => ipcRenderer.invoke('displays:resolved'),
  identifyDisplays: () => ipcRenderer.invoke('displays:identify'),
  reopenOutput: (which) => ipcRenderer.invoke('output:reopen', which),
  openLibraryFolder: () => ipcRenderer.invoke('app:openLibraryFolder'),

  // WorshipTools migration
  wtScan: (opts) => ipcRenderer.invoke('wt:scan', opts),
  wtPreview: (opts) => ipcRenderer.invoke('wt:preview', opts),
  wtImport: (opts) => ipcRenderer.invoke('wt:import', opts),
  onWtProgress: (cb) => ipcRenderer.on('wt:progress', (e, msg) => cb(msg)),

  platform: process.platform,
  systemDialog: (text, ask) => ipcRenderer.sendSync('dialog:sync', { text, ask }),

  // Backups, notices and crash recovery
  listBackups: () => ipcRenderer.invoke('backup:list'),
  backupNow: () => ipcRenderer.invoke('backup:now'),
  chooseBackupFolder: () => ipcRenderer.invoke('backup:chooseFolder'),
  clearBackupFolder: () => ipcRenderer.invoke('backup:clearFolder'),
  restoreBackup: (id) => ipcRenderer.invoke('backup:restore', id),
  restoreFromFolder: () => ipcRenderer.invoke('backup:restoreFromFolder'),
  saveSession: (s) => ipcRenderer.send('session:save', s),
  recoverSession: () => ipcRenderer.invoke('session:recover'),
  getNotices: () => ipcRenderer.invoke('app:notices'),
  onNotice: (cb) => ipcRenderer.on('app:notice', (e, n) => cb(n)),
  onDisplaysChanged: (cb) => ipcRenderer.on('displays:changed', () => cb()),

  // Events (control window)
  onOutputStatus: (cb) => ipcRenderer.on('output:status', (e, data) => cb(data)),
  onRemoteCommand: (cb) => ipcRenderer.on('remote:command', (e, data) => cb(data)),
  onRemoteStatus: (cb) => ipcRenderer.on('remote:status', (e, data) => cb(data)),
  onPreviewRender: (cb) => ipcRenderer.on('preview:render', (e, data) => cb(data)),

  // Events (output window)
  onRender: (cb) => ipcRenderer.on('render', (e, data) => cb(data))
});
