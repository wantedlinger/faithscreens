// FaithScreens control window logic.

const $ = (id) => document.getElementById(id);

// ---------- State ----------

let settings = null;            // { theme: {...} }
if (window.api.platform === 'win32') {
  window.alert = (text) => { window.api.systemDialog(text, false); };
  window.confirm = (text) => window.api.systemDialog(text, true);
}

// The browser planner has no projector, so nothing there is "live".
const LIVE_WORD = window.api.planner ? 'SHOWING' : 'LIVE';

let library = { songs: [] };
let currentSong = null;         // selected song object
let deck = [];                  // [{ label, lines, meta: { small } }]
let liveIndex = -1;
let mode = 'clear';             // clear | slide | blank | black
let prevMode = 'clear';
let currentMedia = null;        // foreground media cue playing on all outputs
let outputsEnabled = { main: true, stage: true, stream: true };
let activeMessage = null;       // { text, targets: {main, stage, stream} }
let activeTimer = null;         // { kind: 'countdown'|'elapsed', endsAt?, startedAt? }
let loopTimerId = null;         // auto-advance interval for pre-service loops
let bibleData = null;
let bibleId = 'kjv';
let editingSongId = null;
let servicesDoc = { services: [] };
let currentServiceId = null;
let selectedServiceItemId = null;
let currentArrangement = null;  // saved song order in use (null = as written)
let editorMode = 'song';        // the song editor doubles as the text-slide editor
let editingTextItemId = null;

// ---------- Live state push ----------

// Background is simple: the selected song's own background if it has one,
// otherwise the global default (the DEFAULT-badged item in Settings > Media,
// or a plain color).
function currentBackground() {
  if (currentSong && currentSong.background) return currentSong.background;
  return (settings && settings.theme.background) || { type: 'color', value: '#000000' };
}

// What the caption line on an output should say for the current slide,
// based on that output's settings (title / title+author / copyright /
// custom text / nothing).
function computeCaption(prefs, meta) {
  if (!meta) return '';
  const p = prefs || {};
  switch (p.caption || 'title') {
    case 'none': return '';
    case 'custom': return p.customCaption || '';
    case 'copyright': return meta.copyright || '';
    case 'title-author': return [meta.reference || meta.title, meta.author].filter(Boolean).join(' • ');
    default: return meta.reference || meta.title || '';
  }
}

function buildState() {
  // slide/next are always included when a slide is selected - the main and
  // stream outputs only draw them in 'slide' mode, but the stage display
  // keeps showing them so the band never loses the words.
  const slide = liveIndex >= 0 ? deck[liveIndex] : null;
  const n = liveIndex >= 0 ? deck[liveIndex + 1] : null;
  const next = n
    ? { label: n.label, lines: n.lines, isMedia: n.type === 'media' }
    : null;
  const prefs = settings ? settings.outputs : {};
  return {
    mode,
    slide,
    next,
    media: currentMedia,
    outputs: { ...outputsEnabled },
    outputPrefs: prefs,
    captions: {
      main: computeCaption(prefs && prefs.main, slide && slide.meta),
      stream: computeCaption(prefs && prefs.stream, slide && slide.meta)
    },
    message: activeMessage,
    timer: activeTimer,
    logo: settings ? settings.theme.logo : null,
    theme: settings ? settings.theme : null,
    background: currentBackground()
  };
}

function pushState() {
  const state = buildState();
  window.api.sendOutputState(state);
  window.api.saveSession({
    deck, liveIndex, mode, prevMode, currentMedia, activeMessage, activeTimer, outputsEnabled,
    songId: currentSong && currentSong.id, currentServiceId, selectedServiceItemId, currentArrangement,
    title: $('deck-title').textContent, sub: $('deck-sub').textContent
  });
  renderPreview(state);
  renderSlideGridLiveMarkers();
  $('btn-hide-text').classList.toggle('live-on', mode === 'blank');
  $('btn-hide-text').innerHTML = (mode === 'blank' ? 'Show Text' : 'Hide Text') + ' <kbd>B</kbd>';
  $('btn-black').classList.toggle('live-on', mode === 'black');
}

// ---------- Local preview ----------

function renderPreview(state) {
  // When a media cue (or the logo) is showing, the preview mirrors it.
  const bg = (state.mode === 'media' && state.media)
    ? { type: state.media.kind, url: state.media.url }
    : (state.mode === 'logo' && state.logo)
      ? { type: 'image', url: state.logo.url }
      : (state.background || { type: 'color', value: '#000' });
  const pvBg = $('pv-bg'), pvVideo = $('pv-video');
  pvBg.style.backgroundSize = state.mode === 'logo' ? 'contain' : 'cover';
  pvBg.style.backgroundRepeat = state.mode === 'logo' ? 'no-repeat' : '';
  if (bg.type === 'video' && bg.url) {
    pvBg.style.backgroundImage = 'none';
    if (pvVideo.getAttribute('src') !== bg.url) { pvVideo.setAttribute('src', bg.url); pvVideo.play().catch(() => {}); }
    pvVideo.style.display = 'block';
  } else if (bg.type === 'image' && bg.url) {
    pvVideo.style.display = 'none'; pvVideo.removeAttribute('src');
    pvBg.style.backgroundImage = 'url("' + bg.url + '")';
    pvBg.style.backgroundColor = '#000';
  } else {
    pvVideo.style.display = 'none'; pvVideo.removeAttribute('src');
    pvBg.style.backgroundImage = 'none';
    pvBg.style.backgroundColor = bg.value || '#000';
  }

  const t = state.theme || {};
  const pvText = $('pv-text');
  const frame = $('preview-frame');
  const scale = frame.clientHeight / 1080;
  pvText.style.fontFamily = t.fontFamily ? '"' + t.fontFamily + '", sans-serif' : 'sans-serif';
  pvText.style.fontWeight = t.fontWeight || 600;
  pvText.style.color = t.textColor || '#fff';
  pvText.style.textAlign = t.align || 'center';
  pvText.style.textTransform = t.textTransform || 'none';
  pvText.style.lineHeight = t.lineHeight || 1.35;
  pvText.style.fontSize = Math.max(6, Math.round((t.fontSize || 64) * scale)) + 'px';
  pvText.style.justifyContent = (t.valign === 'top') ? 'flex-start' : (t.valign === 'bottom') ? 'flex-end' : 'center';
  pvText.style.textShadow = t.textShadow !== false ? '0 2px 8px rgba(0,0,0,.8)' : 'none';

  const wrap = $('pv-text-wrap');
  wrap.style.transitionDuration = (t.transition === 'cut' ? 0 : 190) + 'ms';

  // Mini notation band mirroring the main output
  const pvNot = $('pv-notation');
  const mainPrefs = (state.outputPrefs && state.outputPrefs.main) || {};
  const pvShowNot = state.mode === 'slide' && state.slide && state.slide.notation && mainPrefs.showNotation !== false;
  pvNot.style.display = pvShowNot ? 'flex' : 'none';
  if (pvShowNot) pvNot.querySelector('img').src = state.slide.notation;
  wrap.style.bottom = pvShowNot ? '34%' : '0';
  $('pv-black').style.opacity = state.mode === 'black' ? 1 : 0;
  if (state.mode === 'slide' && state.slide) {
    pvText.textContent = state.slide.lines.join('\n');
    $('pv-meta').textContent = (state.captions && state.captions.main) || '';
    wrap.style.opacity = 1;
  } else {
    wrap.style.opacity = 0;
  }

  const status = $('pv-status');
  if (!state.outputs || state.outputs.main === false) { status.textContent = 'MAIN OFF'; status.className = ''; $('pv-black').style.opacity = 1; }
  else if (state.mode === 'logo') { status.textContent = 'LOGO'; status.className = ''; }
  else if (state.mode === 'media' && state.media) { status.textContent = 'MEDIA'; status.className = 'live'; }
  else if (state.mode === 'slide' && state.slide) { status.textContent = LIVE_WORD; status.className = 'live'; }
  else if (state.mode === 'black') { status.textContent = 'BLACK'; status.className = ''; }
  else if (state.mode === 'blank') { status.textContent = 'TEXT HIDDEN'; status.className = ''; }
  else { status.textContent = 'CLEAR'; status.className = ''; }

  const pvMsg = $('pv-msg');
  const showMsg = state.message && state.message.targets && state.message.targets.main &&
    state.outputs && state.outputs.main !== false;
  pvMsg.style.display = showMsg ? 'block' : 'none';
  if (showMsg) pvMsg.textContent = state.message.text;
}

// Slide group colours, so an operator reads the deck at a glance (the
// convention ProPresenter and Presenter both use).
const SECTION_COLORS = [
  [/^chorus|^refrain/i, '#b1393c'],
  [/^pre-?chorus/i, '#3f7d53'],
  [/^verse/i, '#46647e'],
  [/^bridge/i, '#6d5a8f'],
  [/^(tag|ending|outro|coda)/i, '#8a6d1a'],
  [/^(intro|interlude|vamp)/i, '#777777']
];

function sectionColor(label) {
  for (const [re, color] of SECTION_COLORS) if (re.test(label || '')) return color;
  return '#9a9a9a';
}

// ---------- Deck (slide grid) ----------

// The order a saved arrangement plays, or null for the song as written.
function arrangementOrder(song) {
  if (!currentArrangement) return null;
  const arr = (song.arrangements || []).find(a => a.name === currentArrangement);
  return arr && arr.order && arr.order.length ? arr.order : null;
}

function songToDeck(song) {
  const max = settings.theme.maxLinesPerSlide || 4;
  const meta = { title: song.title, author: song.author || '', copyright: song.copyright || '' };
  const slides = [];
  const order = arrangementOrder(song);
  const byLabel = new Map(song.sections.map(sec => [sec.label, sec]));
  const sections = order ? order.map(l => byLabel.get(l)).filter(Boolean) : song.sections;
  for (const section of sections) {
    // Sheet-music image attached to this section (keyed by section label).
    const notation = (song.notation && song.notation[section.label]) || null;
    for (const s of SongParser.sectionToSlides(section, max)) {
      slides.push({ label: s.label, lines: s.lines, meta, notation });
    }
  }
  return slides;
}

function renderDeck() {
  const grid = $('slide-grid');
  grid.innerHTML = '';
  if (!deck.length) {
    grid.innerHTML = '<div class="empty-note">Pick a song, look up a Bible passage, or import your files to get started.<br>Click any slide to send it to the screen.</div>';
    return;
  }
  const liveModes = ['slide', 'media'];
  deck.forEach((slide, i) => {
    const isLive = i === liveIndex && liveModes.includes(mode);
    const card = document.createElement('div');
    card.className = 'slide-card' + (isLive ? ' live' : '');
    // The thumbnail mirrors the audience screen: a dark 16:9 frame with the
    // lines centred, or the media itself for a media cue.
    const stage = slide.type === 'media'
      ? (slide.media.kind === 'video'
          ? '<div class="sc-video">VIDEO</div>'
          : '<img class="sc-media" src="' + slide.media.url + '">')
      : '<div class="sc-text">' + escapeHtml(slide.lines.join('\n')) + '</div>' +
        (slide.notation ? '<div class="sc-not"><img src="' + slide.notation + '"></div>' : '');
    card.innerHTML =
      '<div class="sc-top">' +
      '<span class="sc-dot" style="background:' + sectionColor(slide.label) + '"></span>' +
      '<span class="sc-label">' + escapeHtml(slide.label || 'Slide ' + (i + 1)) + '</span>' +
      (isLive ? '<span class="sc-live">' + LIVE_WORD + '</span>' : '') +
      '</div><div class="sc-stage">' + stage + '</div>';
    card.addEventListener('click', () => goLive(i));
    grid.appendChild(card);
  });
}

function renderSlideGridLiveMarkers() {
  document.querySelectorAll('.slide-card').forEach((card, i) => {
    const isLive = i === liveIndex && (mode === 'slide' || mode === 'media');
    card.classList.toggle('live', isLive);
    const top = card.querySelector('.sc-top');
    if (!top) return;
    const tag = top.querySelector('.sc-live');
    if (isLive && !tag) top.insertAdjacentHTML('beforeend', '<span class="sc-live">' + LIVE_WORD + '</span>');
    if (!isLive && tag) tag.remove();
  });
}

function goLive(i) {
  if (i < 0 || i >= deck.length) return;
  liveIndex = i;
  const s = deck[i];
  if (s.type === 'media' && s.media) {
    currentMedia = { ...s.media };
    mode = 'media';
  } else {
    currentMedia = null;
    mode = 'slide';
  }
  pushState();
  const card = document.querySelectorAll('.slide-card')[i];
  if (card) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function nextSlide() {
  if (liveIndex < deck.length - 1) { goLive(liveIndex + 1); return; }
  advanceService(1); // end of this item: flow into the next service item
}

function prevSlide() {
  if (liveIndex > 0) { goLive(liveIndex - 1); return; }
  advanceService(-1); // start of this item: step back into the previous one
}

// When the live deck came from a service item, pressing past its edge moves
// through the service running order automatically.
async function advanceService(dir) {
  const svc = currentService();
  if (!svc || !selectedServiceItemId) return;
  const idx = svc.items.findIndex(i => i.id === selectedServiceItemId);
  if (idx < 0) return;
  const target = svc.items[idx + dir];
  if (!target) return; // first/last item: stay put
  await openServiceItem(target);
  if (deck.length) goLive(dir > 0 ? 0 : deck.length - 1);
}

// ---------- Songs ----------

function renderSongList() {
  const q = $('song-search').value.trim().toLowerCase();
  const list = $('song-list');
  list.innerHTML = '';
  const songs = library.songs.filter(s =>
    !q || s.title.toLowerCase().includes(q) ||
    (s.author || '').toLowerCase().includes(q) ||
    s.sections.some(sec => sec.lines.some(l => l.toLowerCase().includes(q)))
  );
  if (!songs.length) {
    list.innerHTML = '<div class="hint" style="padding:12px;">' +
      (library.songs.length ? 'No songs match your search.' : 'No songs yet. Use Import Files to bring in your existing lyrics, or New Song to type one in.') +
      '</div>';
    return;
  }
  for (const song of songs) {
    const el = document.createElement('div');
    el.className = 'song-item' + (currentSong && currentSong.id === song.id ? ' selected' : '');
    el.innerHTML = '<div class="t">' + escapeHtml(song.title) + '</div>' +
      (song.author ? '<div class="a">' + escapeHtml(song.author) + '</div>' : '');
    el.addEventListener('click', () => selectSong(song));
    list.appendChild(el);
  }
}

function selectSong(song, keepArrangement) {
  currentSong = song;
  selectedServiceItemId = null; // loaded directly, not via the service order
  if (!keepArrangement) currentArrangement = song.defaultArrangement || null;
  deck = songToDeck(song);
  liveIndex = -1;
  $('deck-title').textContent = song.title;
  $('deck-sub').textContent = [song.author, song.copyright].filter(Boolean).join(' • ');
  $('btn-edit-song').style.display = '';
  $('btn-delete-song').style.display = '';
  $('btn-song-bg').style.display = '';
  $('btn-song-bg').textContent = song.background ? 'Background ✓' : 'Background';
  $('btn-song-notation').style.display = '';
  $('btn-song-notation').textContent = (song.notation && Object.keys(song.notation).length) ? 'Notation ✓' : 'Notation';
  renderArrangementControl(song);
  $('btn-slides-refresh').style.display = 'none';
  if (mode === 'slide' || mode === 'blank') pushState();
  renderSongList();
  renderDeck();
}

async function refreshLibrary() {
  library = await window.api.getLibrary();
  if (currentSong) currentSong = library.songs.find(s => s.id === currentSong.id) || null;
  renderSongList();
}

// ---------- Bible ----------

const BIBLE_NAMES = { kjv: 'KJV', asv: 'ASV', bsb: 'BSB', web: 'WEB', esv: 'ESV' };
const TRANSLATION_ORDER = ['esv', 'kjv', 'bsb', 'asv', 'web'];
let esvOnline = false; // true only when ESV comes from the api.esv.org key

async function initBible() {
  const ids = await window.api.listBibles();
  const sel = $('bible-translation');
  const current = sel.value;
  sel.innerHTML = '';
  // A local ESV file works offline; the API key is only a fallback.
  esvOnline = !ids.includes('esv') && !!settings.esvApiKey;
  const options = [...ids];
  if (esvOnline) options.push('esv');
  options.sort((a, b) => {
    const ia = TRANSLATION_ORDER.indexOf(a), ib = TRANSLATION_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  for (const id of options) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = (BIBLE_NAMES[id] || id.toUpperCase()) + (id === 'esv' && esvOnline ? ' (online)' : '');
    sel.appendChild(opt);
  }
  const usesApi = (id) => id === 'esv' && esvOnline;
  if (options.length) {
    const last = settings.lastBibleId;
    const preferred = options.includes(last) ? last : (ids.includes('esv') ? 'esv' : 'kjv');
    bibleId = options.includes(current) ? current : (options.includes(preferred) ? preferred : options[0]);
    sel.value = bibleId;
    if (!usesApi(bibleId)) bibleData = await window.api.loadBible(bibleId);
  } else {
    $('bible-hint').textContent = 'No Bible translations found.';
  }
  sel.onchange = async () => {
    bibleId = sel.value;
    settings = await window.api.setSettings({ lastBibleId: bibleId });
    if (!usesApi(bibleId)) bibleData = await window.api.loadBible(bibleId);
  };

  // ESV API key management (only needed on Macs without a local ESV)
  $('esv-key').value = settings.esvApiKey || '';
  $('esv-key-row').style.display = ids.includes('esv') ? 'none' : '';
  $('esv-key-save').onclick = async () => {
    settings = await window.api.setSettings({ esvApiKey: $('esv-key').value.trim() });
    await initBible();
    if (esvOnline) {
      $('bible-translation').value = 'esv';
      bibleId = 'esv';
    }
  };
}

// Turn a reference string into the live deck. Returns the verse list on
// success, or { error } - used by the Bible tab and by service items.
async function scriptureToDeck(input) {
  const ref = Bible.parseRef(input); // book names parse locally even for ESV
  let res;
  if (bibleId === 'esv' && esvOnline) {
    res = await window.api.esvLookup(input);
    if (res.error) return res;
  } else {
    if (!bibleData) return { error: 'No Bible translation loaded.' };
    if (ref.error) return ref;
    res = Bible.getVerses(bibleData, ref);
    if (res.error) return res;
  }

  currentSong = null;
  selectedServiceItemId = null; // loaded directly, not via the service order
  $('btn-edit-song').style.display = 'none';
  $('btn-delete-song').style.display = 'none'; $('btn-song-bg').style.display = 'none'; $('btn-song-notation').style.display = 'none'; $('btn-slides-refresh').style.display = 'none'; renderArrangementControl(null);
  const label = bibleId === 'esv' ? 'ESV' : bibleId.toUpperCase();
  const perVerse = (num) => ref.error
    ? res.reference + ' v' + num
    : ref.bookName + ' ' + ref.chapter + ':' + num;
  deck = res.verses.map(v => ({
    label: perVerse(v.num),
    lines: [v.text],
    meta: { reference: perVerse(v.num) + ' (' + label + ')' }
  }));
  liveIndex = -1;
  $('deck-title').textContent = res.reference + ' (' + label + ')';
  $('deck-sub').textContent = '';
  renderSongList();
  renderDeck();
  return res;
}

async function bibleGo() {
  const input = $('bible-ref').value;
  if (!input.trim()) return;
  const resultEl = $('bible-result');
  resultEl.innerHTML = (bibleId === 'esv' && esvOnline) ? '<div class="hint" style="padding:8px;">Looking up in ESV...</div>' : '';
  const res = await scriptureToDeck(input);
  if (res.error) { resultEl.innerHTML = '<div class="hint" style="padding:8px;">' + escapeHtml(res.error) + '</div>'; return; }

  // Sidebar verse list for quick jumping.
  resultEl.innerHTML = '';
  res.verses.forEach((v, i) => {
    const el = document.createElement('div');
    el.className = 'verse-item';
    el.innerHTML = '<span class="vn">' + v.num + '</span>' + escapeHtml(v.text);
    el.addEventListener('click', () => goLive(i));
    resultEl.appendChild(el);
  });
}

// ---------- Media / backgrounds ----------

// Where a media file is used, so nobody removes one a service still needs.
function mediaUsers(item) {
  const used = [];
  for (const s of servicesDoc.services) if (s.items.some(i => i.type === 'media' && i.url === item.url)) used.push(s.name);
  for (const s of library.songs) if (s.background && s.background.url === item.url) used.push(s.title);
  return used;
}

async function renderMedia() {
  const items = await window.api.listMedia();
  const grid = $('media-grid');
  grid.innerHTML = '';
  if (!items.length) {
    grid.innerHTML = '<div class="hint" style="grid-column:1/-1;padding:8px;">No backgrounds yet. Import JPG/PNG images or MP4/MOV video loops.</div>';
    return;
  }
  const defaultName = (settings.theme.background && settings.theme.background.type !== 'color') ? settings.theme.background.value : null;
  const playingName = (mode === 'media' && currentMedia) ? currentMedia.name : null;
  for (const item of items) {
    const isDefault = item.name === defaultName;
    const tile = document.createElement('div');
    tile.className = 'media-tile' +
      (isDefault ? ' default-bg' : '') +
      (item.name === playingName ? ' playing' : '');
    tile.title = isDefault ? 'This is the global default background' : 'Click to use as the global default background';
    tile.innerHTML =
      (item.kind === 'video'
        ? '<video src="' + item.url + '" muted preload="metadata"></video><span class="badge">VIDEO</span>'
        : '<img src="' + item.url + '" loading="lazy">') +
      (item.name === playingName ? '<span class="play-badge">PLAYING</span>' : '') +
      (isDefault ? '<span class="default-badge">DEFAULT</span>' : '') +
      '<div class="tools">' +
      '<button class="play" title="Play fullscreen on all outputs">&#9654;</button>' +
      '<button class="del" title="Remove from library">&#10005;</button>' +
      '</div>';
    // Click an image = use as global default. That's the whole model.
    tile.addEventListener('click', async (e) => {
      if (e.target.closest('.tools')) return;
      settings = await window.api.setSettings({ theme: { background: { type: item.kind, value: item.name, url: item.url } } });
      pushState();
      renderMedia();
    });
    tile.querySelector('.play').addEventListener('click', () => playMedia(item));
    tile.querySelector('.del').addEventListener('click', async () => {
      const users = mediaUsers(item);
      if (!confirm('Remove "' + item.name + '"?' + (users.length
        ? '\n\nIt is used in: ' + users.slice(0, 6).join(', ') + (users.length > 6 ? ' and ' + (users.length - 6) + ' more' : '') + '.'
        : ''))) return;
      await window.api.deleteMedia(item.name);
      if (settings.theme.background && settings.theme.background.value === item.name) {
        settings = await window.api.setSettings({ theme: { background: { type: 'color', value: '#000000' } } });
      }
      pushState();
      renderMedia();
    });
    grid.appendChild(tile);
  }
}

// ---------- Theme form ----------

function initThemeForm() {
  const t = settings.theme;
  $('th-font').value = t.fontFamily;
  $('th-size').value = t.fontSize;
  $('th-size-val').textContent = t.fontSize + 'px';
  $('th-weight').value = String(t.fontWeight);
  $('th-color').value = t.textColor;
  $('th-shadow').checked = t.textShadow !== false;
  $('th-uppercase').checked = t.textTransform === 'uppercase';
  $('th-align').value = t.align;
  $('th-valign').value = t.valign;
  $('th-bgcolor').value = (t.background && t.background.type === 'color') ? t.background.value : '#000000';
  $('th-lines').value = t.maxLinesPerSlide;
  $('th-lines-val').textContent = t.maxLinesPerSlide;

  const save = async (patch) => {
    settings = await window.api.setSettings({ theme: patch });
    pushState();
  };

  $('th-font').addEventListener('change', e => save({ fontFamily: e.target.value }));
  $('th-size').addEventListener('input', e => {
    $('th-size-val').textContent = e.target.value + 'px';
    save({ fontSize: +e.target.value });
  });
  $('th-weight').addEventListener('change', e => save({ fontWeight: +e.target.value }));
  $('th-color').addEventListener('input', e => save({ textColor: e.target.value }));
  $('th-shadow').addEventListener('change', e => save({ textShadow: e.target.checked }));
  $('th-uppercase').addEventListener('change', e => save({ textTransform: e.target.checked ? 'uppercase' : 'none' }));
  $('th-align').addEventListener('change', e => save({ align: e.target.value }));
  $('th-transition').value = t.transition || 'fade';
  $('th-transition').addEventListener('change', e => save({ transition: e.target.value }));
  $('th-valign').addEventListener('change', e => save({ valign: e.target.value }));
  $('th-bgcolor').addEventListener('input', async (e) => {
    await save({ background: { type: 'color', value: e.target.value } });
  });
  $('th-lines').addEventListener('input', async (e) => {
    $('th-lines-val').textContent = e.target.value;
    settings = await window.api.setSettings({ theme: { maxLinesPerSlide: +e.target.value } });
    if (currentSong) {
      const wasLive = liveIndex;
      deck = songToDeck(currentSong);
      liveIndex = Math.min(wasLive, deck.length - 1);
      renderDeck();
    }
    pushState();
  });
}

// ---------- Outputs settings panel ----------

let displayChoices = [];

// Fill the display menus; runs again whenever a screen is plugged in or out.
async function refreshDisplayChoices() {
  settings = await window.api.getSettings();
  const displays = displayChoices = await window.api.listDisplays();
  for (const key of ['main', 'stage', 'stream']) {
    const sel = $('disp-' + key);
    sel.innerHTML = '';
    const addOpt = (value, label) => {
      const o = document.createElement('option');
      o.value = value; o.textContent = label;
      sel.appendChild(o);
    };
    addOpt('auto', 'Auto (pick for me)');
    addOpt('window', 'Window (draggable)');
    for (const d of displays) addOpt(d.id, d.label);
    const saved = String((settings.displays && settings.displays[key]) || 'auto');
    // A display that is pinned but not plugged in right now stays selected and
    // says so, rather than quietly reverting to Auto.
    if (!['auto', 'window'].includes(saved) && !displays.some(d => d.id === saved)) {
      const meta = (settings.displayMeta || {})[key];
      addOpt(saved, 'Saved display' + (meta ? ' (' + meta.width + '×' + meta.height + ')' : '') + ' - not connected');
    }
    sel.value = saved;
  }
  renderDisplayStatus();
}

async function initOutputsPanel() {
  await refreshDisplayChoices();
  for (const key of ['main', 'stage', 'stream']) {
    $('disp-' + key).addEventListener('change', async (e) => {
      const chosen = displayChoices.find(d => d.id === e.target.value);
      settings = await window.api.setSettings({
        displays: { [key]: e.target.value },
        displayMeta: chosen ? { [key]: chosen.meta } : {}
      });
      // Move the window now if it's already open.
      await window.api.reopenOutput(key);
      renderDisplayStatus();
    });
  }
  $('btn-identify').addEventListener('click', () => window.api.identifyDisplays());

  // Caption controls (main + stream share the same pattern)
  const wireCaption = (which, selId, customId) => {
    const prefs = settings.outputs[which] || {};
    $(selId).value = prefs.caption || 'title';
    $(customId).value = prefs.customCaption || '';
    $(customId).style.display = (prefs.caption === 'custom') ? '' : 'none';
    $(selId).addEventListener('change', async (e) => {
      $(customId).style.display = e.target.value === 'custom' ? '' : 'none';
      settings = await window.api.setSettings({ outputs: { [which]: { caption: e.target.value } } });
      pushState();
    });
    $(customId).addEventListener('input', async (e) => {
      settings = await window.api.setSettings({ outputs: { [which]: { customCaption: e.target.value } } });
      pushState();
    });
  };
  wireCaption('main', 'cap-main', 'cap-main-custom');
  wireCaption('stream', 'cap-stream', 'cap-stream-custom');

  // Logo + watermark selects (images from the media library)
  const mediaItems = (await window.api.listMedia()).filter(m => m.kind === 'image');
  const fillImageSelect = (sel, savedName) => {
    sel.innerHTML = '';
    const none = document.createElement('option');
    none.value = ''; none.textContent = 'None';
    sel.appendChild(none);
    for (const m of mediaItems) {
      const o = document.createElement('option');
      o.value = m.name; o.textContent = m.name.replace(/\.[^.]+$/, '');
      sel.appendChild(o);
    }
    sel.value = savedName && mediaItems.some(m => m.name === savedName) ? savedName : '';
  };
  const toRef = (name) => {
    const m = mediaItems.find(x => x.name === name);
    return m ? { url: m.url, name: m.name } : null;
  };
  fillImageSelect($('logo-select'), settings.theme.logo && settings.theme.logo.name);
  $('logo-select').addEventListener('change', async (e) => {
    settings = await window.api.setSettings({ theme: { logo: toRef(e.target.value) } });
    pushState();
  });
  fillImageSelect($('wm-main'), settings.outputs.main.watermark && settings.outputs.main.watermark.name);
  fillImageSelect($('wm-stream'), settings.outputs.stream.watermark && settings.outputs.stream.watermark.name);
  $('wm-main').addEventListener('change', async (e) => {
    settings = await window.api.setSettings({ outputs: { main: { watermark: toRef(e.target.value) } } });
    pushState();
  });
  $('wm-stream').addEventListener('change', async (e) => {
    settings = await window.api.setSettings({ outputs: { stream: { watermark: toRef(e.target.value) } } });
    pushState();
  });
  $('wm-corner').value = settings.outputs.main.watermarkCorner || 'tr';
  $('wm-corner').addEventListener('change', async (e) => {
    settings = await window.api.setSettings({ outputs: {
      main: { watermarkCorner: e.target.value },
      stream: { watermarkCorner: e.target.value }
    } });
    pushState();
  });

  // Remote control API
  $('remote-enabled').checked = !!settings.remote.enabled;
  $('remote-lan').checked = !!settings.remote.lan;
  $('remote-port').value = settings.remote.port || 7777;
  const saveRemote = async (patch) => {
    settings = await window.api.setSettings({ remote: patch });
    if (!settings.remote.enabled) $('remote-status').textContent = 'Remote API is off.';
  };
  $('remote-enabled').addEventListener('change', e => saveRemote({ enabled: e.target.checked }));
  $('remote-lan').addEventListener('change', e => saveRemote({ lan: e.target.checked }));
  $('remote-port').addEventListener('change', e => saveRemote({ port: parseInt(e.target.value, 10) || 7777 }));
  if (!settings.remote.enabled) $('remote-status').textContent = 'Remote API is off.';

  // Notation per-output toggles
  for (const key of ['main', 'stage', 'stream']) {
    const cb = $('not-' + key);
    cb.checked = settings.outputs[key].showNotation !== false;
    cb.addEventListener('change', async (e) => {
      settings = await window.api.setSettings({ outputs: { [key]: { showNotation: e.target.checked } } });
      pushState();
    });
  }

  // Stage display content
  $('stage-clock').checked = settings.outputs.stage.showClock !== false;
  $('stage-next').checked = settings.outputs.stage.showNext !== false;
  $('stage-clock').addEventListener('change', async (e) => {
    settings = await window.api.setSettings({ outputs: { stage: { showClock: e.target.checked } } });
    pushState();
  });
  $('stage-next').addEventListener('change', async (e) => {
    settings = await window.api.setSettings({ outputs: { stage: { showNext: e.target.checked } } });
    pushState();
  });

  // Stream look (moved here from the Theme tab)
  const st = settings.theme.stream || {};
  $('th-stream-bg').value = st.bgColor || '#000000';
  $('th-stream-size').value = st.fontSize || 44;
  $('th-stream-size-val').textContent = (st.fontSize || 44) + 'px';
  $('th-stream-band').checked = st.band !== false;
  const saveStream = async (patch) => {
    settings = await window.api.setSettings({ theme: { stream: patch } });
    pushState();
  };
  // The band is forced off for chroma backgrounds - grey the checkbox out so
  // the UI matches what the stream actually does.
  const syncBandUI = () => {
    const chroma = ($('th-stream-bg').value || '#000000').toLowerCase() !== '#000000';
    $('th-stream-band').disabled = chroma;
    $('band-note').textContent = chroma ? '(off automatically for chroma key)' : '';
  };
  syncBandUI();
  $('th-stream-bg').addEventListener('change', e => { saveStream({ bgColor: e.target.value }); syncBandUI(); });
  $('th-stream-size').addEventListener('input', e => {
    $('th-stream-size-val').textContent = e.target.value + 'px';
    saveStream({ fontSize: +e.target.value });
  });
  $('th-stream-band').addEventListener('change', e => saveStream({ band: e.target.checked }));
}

// ---------- Song editor ----------

// Text-slide editor (reuses the song editor's modal).
function openTextEditor(item) {
  editorMode = 'text';
  editingSongId = null;
  editingTextItemId = item ? item.id : null;
  $('editor-title').textContent = item ? 'Edit text slides' : 'New text slides';
  $('ed-meta-row').style.display = 'none';
  $('ed-hint').textContent = 'Blank lines split this into separate slides.';
  $('ed-title').placeholder = 'Title (e.g. Welcome)';
  $('ed-lyrics').placeholder = 'Welcome to our church\n\nConnect card in the foyer';
  $('ed-title').value = item ? (item.title || '') : '';
  $('ed-lyrics').value = item ? (item.body || '') : '';
  $('ed-save').textContent = 'Save slides';
  $('editor-overlay').style.display = 'flex';
  $('ed-title').focus();
}

function openEditor(song) {
  editorMode = 'song';
  editingTextItemId = null;
  $('ed-meta-row').style.display = '';
  $('ed-hint').textContent = 'Write section names on their own line (Verse 1, Chorus, Bridge...). Blank lines split slides.';
  $('ed-title').placeholder = 'Song title';
  $('ed-save').textContent = 'Save Song';
  editingSongId = song ? song.id : null;
  $('editor-title').textContent = song ? 'Edit Song' : 'New Song';
  $('ed-title').value = song ? song.title : '';
  $('ed-author').value = song ? (song.author || '') : '';
  $('ed-copyright').value = song ? (song.copyright || '') : '';
  $('ed-lyrics').value = song
    ? song.sections.map(s => SongParser.labelLine(s.label) + '\n' + s.lines.join('\n')).join('\n\n')
    : '';
  $('editor-overlay').style.display = 'flex';
  $('ed-title').focus();
}

function closeEditor() { $('editor-overlay').style.display = 'none'; editingSongId = null; editingTextItemId = null; }

async function saveEditor() {
  if (editorMode === 'text') {
    const body = $('ed-lyrics').value.trim();
    if (!body) { $('ed-lyrics').focus(); return; }
    const svc = currentService();
    const existing = svc && svc.items.find(i => i.id === editingTextItemId);
    if (existing) {
      existing.title = $('ed-title').value.trim();
      existing.body = body;
      await saveServicesDoc();
      renderServicePanel();
      openServiceItem(existing);
    } else {
      svcAddItem({ type: 'text', title: $('ed-title').value.trim(), body });
    }
    closeEditor();
    return;
  }
  const title = $('ed-title').value.trim();
  const lyrics = $('ed-lyrics').value;
  if (!title) { $('ed-title').focus(); return; }
  const sections = SongParser.parseManualLyrics(lyrics);
  if (!sections.length) { $('ed-lyrics').focus(); return; }
  // Keep everything the editor doesn't show (arrangements, background, sheet
  // music, CCLI number, where the song came from); only the text changes.
  const existing = editingSongId ? library.songs.find(s => s.id === editingSongId) : null;
  const song = {
    ...(existing || {}),
    id: editingSongId,
    title,
    author: $('ed-author').value.trim(),
    copyright: $('ed-copyright').value.trim(),
    sections
  };
  const saved = await window.api.saveSong(song);
  closeEditor();
  await refreshLibrary();
  selectSong(library.songs.find(s => s.id === saved.id));
}

// Plain-English readout of where each output will actually open.
async function renderDisplayStatus() {
  const el = $('disp-status');
  if (!el) return;
  let r;
  try { r = await window.api.resolvedDisplays(); } catch { return; }
  const names = { main: 'Main', stage: 'Stage', stream: 'Stream' };
  el.innerHTML = ['main', 'stage', 'stream'].map(k => {
    const d = r[k];
    let where;
    if (d.mode === 'window') where = 'its own window';
    else if (d.mode === 'display') where = 'a ' + d.size + ' display' + (d.rematched ? ' (found again after a display change)' : '');
    else if (d.missing) where = 'auto, because the pinned display is not connected';
    else where = 'auto';
    return '<div>' + names[k] + ': ' + where + '</div>';
  }).join('');
}

// ---------- Song order (arrangements) ----------

function renderArrangementControl(song) {
  const wrap = $('arr-wrap'), sel = $('arr-select');
  if (!song) { wrap.style.display = 'none'; return; }
  wrap.style.display = '';
  sel.innerHTML = '';
  const add = (value, text) => {
    const o = document.createElement('option');
    o.value = value; o.textContent = text;
    sel.appendChild(o);
  };
  add('', 'As written');
  for (const a of song.arrangements || []) add(a.name, a.name);
  sel.value = currentArrangement || '';
}

async function applyArrangement(name) {
  if (!currentSong) return;
  currentArrangement = name || null;
  currentSong.defaultArrangement = currentArrangement;
  await window.api.saveSong(currentSong);
  const wasLive = liveIndex;
  deck = songToDeck(currentSong);
  liveIndex = Math.min(wasLive, deck.length - 1);
  renderDeck();
  pushState();
}

// Builder: click sections on the left, they queue on the right in order.
function openArrangementEditor() {
  if (!currentSong) return;
  const song = currentSong;
  const existing = (song.arrangements || []).find(a => a.name === currentArrangement);
  let order = existing ? [...existing.order] : [];
  $('arr-name').value = existing ? existing.name : '';
  $('arr-delete').style.display = existing ? '' : 'none';

  const labels = [...new Set(song.sections.map(sec => sec.label))];
  const draw = () => {
    const left = $('arr-sections');
    left.innerHTML = '';
    for (const l of labels) {
      const el = document.createElement('div');
      el.className = 'arr-chip';
      el.innerHTML = '<span class="sc-dot" style="background:' + sectionColor(l) + '"></span>' + escapeHtml(l);
      el.addEventListener('click', () => { order.push(l); draw(); });
      left.appendChild(el);
    }
    const right = $('arr-order');
    right.innerHTML = '';
    if (!order.length) {
      right.innerHTML = '<div class="arr-empty">Nothing added yet.</div>';
    } else {
      order.forEach((l, i) => {
        const el = document.createElement('div');
        el.className = 'arr-chip';
        el.innerHTML = '<span class="si-num">' + (i + 1) + '</span>' +
          '<span class="sc-dot" style="background:' + sectionColor(l) + '"></span>' +
          escapeHtml(l) + '<span class="x">Remove</span>';
        el.addEventListener('click', () => { order.splice(i, 1); draw(); });
        right.appendChild(el);
      });
    }
  };
  draw();

  const close = () => { $('arr-overlay').style.display = 'none'; };
  $('arr-cancel').onclick = close;
  $('arr-delete').onclick = async () => {
    song.arrangements = (song.arrangements || []).filter(a => a.name !== (existing && existing.name));
    if (currentArrangement === (existing && existing.name)) currentArrangement = null;
    song.defaultArrangement = currentArrangement;
    await window.api.saveSong(song);
    close();
    renderArrangementControl(song);
    deck = songToDeck(song);
    renderDeck();
  };
  $('arr-save').onclick = async () => {
    const name = $('arr-name').value.trim();
    if (!name) { $('arr-name').focus(); return; }
    if (!order.length) return;
    song.arrangements = (song.arrangements || []).filter(a => a.name !== name && a.name !== (existing && existing.name));
    song.arrangements.push({ name, order });
    currentArrangement = name;
    song.defaultArrangement = name;
    await window.api.saveSong(song);
    close();
    renderArrangementControl(song);
    deck = songToDeck(song);
    liveIndex = -1;
    renderDeck();
    pushState();
  };
  $('arr-overlay').style.display = 'flex';
}

// ---------- Services ----------

const SVC_TYPE_LABELS = { song: 'Song', scripture: 'Bible', media: 'Media', slides: 'Slides', text: 'Text' };

function currentService() {
  return servicesDoc.services.find(s => s.id === currentServiceId) || null;
}

async function saveServicesDoc() {
  await window.api.saveServices(servicesDoc);
}

function svcNew() {
  const d = new Date();
  const name = 'Service - ' + d.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
  const svc = { id: 'svc-' + Date.now(), name, items: [] };
  servicesDoc.services.push(svc);
  currentServiceId = svc.id;
  window.api.setSettings({ lastServiceId: currentServiceId });
  saveServicesDoc();
  renderServicePanel();
  return svc;
}

function svcAddItem(item) {
  const svc = currentService() || svcNew();
  item.id = 'it-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
  svc.items.push(item);
  saveServicesDoc();
  renderServicePanel();
  return item;
}

function svcItemTitle(item) {
  if (item.type === 'song') return item.title || 'Song';
  if (item.type === 'scripture') return item.ref;
  if (item.type === 'media') return item.name.replace(/\.[^.]+$/, '');
  if (item.type === 'slides') return item.name;
  if (item.type === 'text') return item.title || (item.body || '').split('\n')[0] || 'Text slide';
  return 'Item';
}

function svcItemSub(item) {
  if (item.type === 'song') return 'Song';
  if (item.type === 'scripture') return 'Scripture (' + (item.translation || bibleId).toUpperCase() + ')';
  if (item.type === 'media') return item.kind === 'video' ? 'Video' : 'Image';
  if (item.type === 'slides') return 'Slides, ' + item.pages.length + ' pages';
  if (item.type === 'text') return 'Text, ' + textItemToDeck(item).length + ' slides';
  return '';
}

function renderServicePanel() {
  const sel = $('service-select');
  sel.innerHTML = '';
  for (const svc of servicesDoc.services) {
    const opt = document.createElement('option');
    opt.value = svc.id;
    opt.textContent = svc.name;
    sel.appendChild(opt);
  }
  const svc = currentService();
  if (svc) sel.value = svc.id;
  $('svc-name').value = svc ? svc.name : '';

  const list = $('service-items');
  list.innerHTML = '';
  if (!svc) {
    list.innerHTML = '<div class="hint" style="padding:10px;">No service yet. Press New, then add songs, scripture, media, and slides in the order you need them on Sunday.</div>';
    return;
  }
  if (!svc.items.length) {
    list.innerHTML = '<div class="hint" style="padding:10px;">Empty service. Use the + buttons above to build the running order.</div>';
    return;
  }
  svc.items.forEach((item, i) => {
    const row = document.createElement('div');
    row.className = 'svc-item' + (item.id === selectedServiceItemId ? ' selected' : '');
    row.innerHTML =
      '<span class="si-num">' + (i + 1) + '</span>' +
      '<span class="si-type ' + item.type + '">' + (SVC_TYPE_LABELS[item.type] || 'Item') + '</span>' +
      '<div class="si-body"><div class="si-title">' + escapeHtml(svcItemTitle(item)) + '</div>' +
      '<div class="si-sub">' + escapeHtml(svcItemSub(item)) + '</div></div>' +
      '<div class="si-tools">' +
      '<button class="up" title="Move up">&#8593;</button>' +
      '<button class="down" title="Move down">&#8595;</button>' +
      (item.type === 'slides' && item.source ? '<button class="refresh" title="Update this deck from its source">&#8635;</button>' : '') +
      '<button class="rm" title="Remove from service">&#10005;</button>' +
      '</div>';
    row.addEventListener('click', (e) => {
      if (e.target.closest('.si-tools')) return;
      openServiceItem(item);
    });
    row.addEventListener('dblclick', () => { if (item.type === 'text') openTextEditor(item); });
    row.querySelector('.up').addEventListener('click', () => {
      if (i === 0) return;
      [svc.items[i - 1], svc.items[i]] = [svc.items[i], svc.items[i - 1]];
      saveServicesDoc(); renderServicePanel();
    });
    row.querySelector('.down').addEventListener('click', () => {
      if (i === svc.items.length - 1) return;
      [svc.items[i + 1], svc.items[i]] = [svc.items[i], svc.items[i + 1]];
      saveServicesDoc(); renderServicePanel();
    });
    const refreshBtn = row.querySelector('.refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', () => refreshSlidesItem(item));
    row.querySelector('.rm').addEventListener('click', () => {
      svc.items.splice(i, 1);
      saveServicesDoc(); renderServicePanel();
    });
    list.appendChild(row);
  });
}

// A typed announcement or welcome item: blank lines split the slides.
function textItemToDeck(item) {
  const blocks = String(item.body || '').split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  const meta = { title: item.title || '' };
  const list = blocks.length ? blocks : [item.title || ''];
  return list.map((block, i) => ({
    label: (item.title || 'Text') + (list.length > 1 ? ' ' + (i + 1) : ''),
    lines: block.split('\n'),
    meta
  }));
}

async function openServiceItem(item) {
  if (item.type === 'song') {
    const song = library.songs.find(s => s.id === item.songId);
    if (!song) { alert('That song is no longer in the library.'); return; }
    selectSong(song);
  } else if (item.type === 'scripture') {
    if (item.translation && item.translation !== bibleId) {
      if (item.translation === 'esv' && esvOnline) {
        bibleId = 'esv';
        $('bible-translation').value = 'esv';
      } else {
        const ids = await window.api.listBibles();
        if (ids.includes(item.translation)) {
          bibleId = item.translation;
          $('bible-translation').value = bibleId;
          bibleData = await window.api.loadBible(bibleId);
        }
      }
    }
    const res = await scriptureToDeck(item.ref);
    if (res.error) { alert(res.error); return; }
  } else if (item.type === 'media') {
    currentSong = null;
    $('btn-edit-song').style.display = 'none';
    $('btn-delete-song').style.display = 'none'; $('btn-song-bg').style.display = 'none'; $('btn-song-notation').style.display = 'none'; renderArrangementControl(null);
    deck = [{ type: 'media', label: svcItemTitle(item), media: { kind: item.kind, url: item.url, name: item.name } }];
    liveIndex = -1;
    $('deck-title').textContent = svcItemTitle(item);
    $('deck-sub').textContent = svcItemSub(item);
    renderDeck();
  } else if (item.type === 'text') {
    currentSong = null;
    $('btn-edit-song').style.display = 'none';
    $('btn-delete-song').style.display = 'none'; $('btn-song-bg').style.display = 'none'; $('btn-song-notation').style.display = 'none'; renderArrangementControl(null);
    deck = textItemToDeck(item);
    liveIndex = -1;
    $('deck-title').textContent = svcItemTitle(item);
    $('deck-sub').textContent = svcItemSub(item);
    renderDeck();
  } else if (item.type === 'slides') {
    currentSong = null;
    $('btn-edit-song').style.display = 'none';
    $('btn-delete-song').style.display = 'none'; $('btn-song-bg').style.display = 'none'; $('btn-song-notation').style.display = 'none'; renderArrangementControl(null);
    if (item.source) {
      const btn = $('btn-slides-refresh');
      btn.style.display = '';
      btn.title = item.source.kind === 'google'
        ? 'Pull the latest version from Google Slides'
        : 'Re-import from ' + item.source.path;
      btn.onclick = () => refreshSlidesItem(item);
    }
    deck = item.pages.map((url, i) => ({
      type: 'media',
      label: 'Slide ' + (i + 1),
      media: { kind: 'image', url, name: item.name + ' - slide ' + (i + 1) }
    }));
    liveIndex = -1;
    $('deck-title').textContent = item.name;
    $('deck-sub').textContent = svcItemSub(item);
    renderDeck();
  }
  // Set AFTER the loaders above (they clear it for direct, non-service loads).
  selectedServiceItemId = item.id;
  renderServicePanel();
}

// ---------- Generic picker overlay ----------

function openPicker({ title, rows, inputMode, placeholder, okLabel, filter, onPick, onInput }) {
  $('picker-title').textContent = title;
  const input = $('picker-input');
  const ok = $('picker-ok');
  const list = $('picker-list');
  input.style.display = inputMode ? '' : 'none';
  ok.style.display = inputMode ? '' : 'none';
  ok.textContent = okLabel || 'Add';
  input.value = '';
  input.placeholder = placeholder || '';
  list.innerHTML = '';
  const close = () => { $('picker-overlay').style.display = 'none'; };
  const draw = (q) => {
    list.innerHTML = '';
    const needle = (q || '').toLowerCase();
    const shown = (rows || []).filter(r => !needle ||
      (r.t + ' ' + (r.s || '')).toLowerCase().includes(needle));
    for (const row of shown) {
      const el = document.createElement('div');
      el.className = 'picker-row';
      el.innerHTML = '<div style="min-width:0"><div class="t">' + escapeHtml(row.t) + '</div>' +
        (row.s ? '<div class="s">' + escapeHtml(row.s) + '</div>' : '') + '</div>' +
        (row.type ? '<span class="si-type ' + row.type + '">' + escapeHtml(SVC_TYPE_LABELS[row.type] || row.type) + '</span>' : '');
      el.addEventListener('click', () => { close(); onPick(row.value); });
      list.appendChild(el);
    }
    return shown;
  };
  draw('');
  if (!rows || !rows.length) {
    if (!inputMode) list.innerHTML = '<div class="hint" style="padding:10px;">Nothing available yet.</div>';
  }
  ok.onclick = () => {
    const v = input.value.trim();
    if (!v) { input.focus(); return; }
    close();
    onInput(v);
  };
  input.oninput = filter ? () => draw(input.value) : null;
  input.onkeydown = (e) => {
    if (e.key !== 'Enter') return;
    // With filtering on, Enter takes the first match; otherwise it submits.
    if (filter) {
      const first = list.querySelector('.picker-row');
      if (first) { first.click(); return; }
    }
    ok.onclick();
  };
  $('picker-cancel').onclick = close;
  $('picker-overlay').style.display = 'flex';
  if (inputMode) input.focus();
}

// ---------- Quick find (Cmd+K) ----------

function openQuickFind() {
  const rows = [];
  const svc = currentService();
  if (svc) {
    svc.items.forEach((item, i) => rows.push({
      t: svcItemTitle(item),
      s: 'In this service, item ' + (i + 1),
      type: item.type,
      value: { kind: 'service', id: item.id }
    }));
  }
  for (const song of library.songs) {
    rows.push({ t: song.title, s: song.author || 'Song library', type: 'song', value: { kind: 'song', id: song.id } });
  }
  openPicker({
    title: 'Find',
    rows,
    inputMode: true,
    filter: true,
    okLabel: 'Look up',
    placeholder: 'Song, service item, or a verse like John 3:16',
    onPick: async (v) => {
      if (v.kind === 'service') {
        const item = (currentService() || { items: [] }).items.find(i => i.id === v.id);
        if (item) await openServiceItem(item);
      } else {
        const song = library.songs.find(s => s.id === v.id);
        if (song) selectSong(song);
      }
    },
    onInput: async (text) => {
      document.querySelector('[data-tab="bible"]').click();
      $('bible-ref').value = text;
      await bibleGo();
    }
  });
}

// ---------- Slides (PDF) import ----------

// Render a PDF's pages into the media store. Returns the folder (so old
// pages can be cleaned up) and the page URLs.
async function renderSlidesPdf(pdfPath, name, say) {
  const { name: pdfName, data } = await window.api.readSlidesPdf(pdfPath);
  const title = name || pdfName;
  const pdf = await pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
  const folder = title.replace(/[^a-zA-Z0-9 _-]/g, '') + '-' + Date.now().toString(36);
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    if (say) say('page ' + p + ' of ' + pdf.numPages);
    const page = await pdf.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 1920 / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    pages.push(await window.api.saveSlidePage({ folder, index: p, dataUrl: canvas.toDataURL('image/png') }));
  }
  return { title, folder, pages };
}

// Status line under the service buttons, restored after a few seconds.
function svcSay(text, holdMs) {
  const hint = $('svc-hint');
  if (!svcSay.original) svcSay.original = hint.textContent;
  hint.textContent = text;
  clearTimeout(svcSay.timer);
  if (holdMs) svcSay.timer = setTimeout(() => { hint.textContent = svcSay.original; }, holdMs);
}

// source records where a deck came from, so it can be refreshed later:
// { kind: 'google', url } or { kind: 'file', path }.
async function importSlidesFromPath(fp, displayName, source) {
  try {
    svcSay('Importing slides...');
    const { title, folder, pages } = await renderSlidesPdf(fp, displayName, (p) => svcSay('Importing slides, ' + p));
    svcAddItem({ type: 'slides', name: title, pages, folder, source: source || null });
    svcSay('Imported "' + title + '" (' + pages.length + ' slides).', 4000);
  } catch (err) {
    svcSay('Slides import failed: ' + err.message, 6000);
  }
}

// Pull the deck again from wherever it came from: a Google Slides link
// (picks up edits made since the import) or the original file on disk.
async function refreshSlidesItem(item) {
  if (!item || !item.source) return;
  const btn = $('btn-slides-refresh');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Refreshing...';
  const oldFolder = item.folder;
  try {
    let pdfPath = null;
    if (item.source.kind === 'google') {
      svcSay('Checking Google Slides for changes...');
      const res = await window.api.fetchGoogleSlides(item.source.url);
      if (res.error) throw new Error(res.error);
      pdfPath = res.pdf;
      if (res.name) item.name = res.name;
    } else {
      svcSay('Reading the original file...');
      const res = await window.api.convertSlides(item.source.path);
      if (res.error) throw new Error(res.error);
      pdfPath = res.pdf;
    }
    const { folder, pages } = await renderSlidesPdf(pdfPath, item.name, (p) => svcSay('Refreshing slides, ' + p));
    item.pages = pages;
    item.folder = folder;
    await saveServicesDoc();
    // A copied service shares its deck's pages, so only clear out the old ones
    // when no other service still shows them.
    const shared = servicesDoc.services.some(s => s.items.some(i => i.folder === oldFolder));
    if (oldFolder && oldFolder !== folder && !shared) await window.api.removeSlidesFolder(oldFolder);
    renderServicePanel();
    if (selectedServiceItemId === item.id) await openServiceItem(item);
    svcSay('Refreshed "' + item.name + '" (' + pages.length + ' slides).', 4000);
  } catch (err) {
    svcSay('Refresh failed: ' + err.message, 8000);
  }
  btn.disabled = false;
  btn.textContent = label;
}

async function showOpenedService(r) {
  library = await window.api.getLibrary();
  servicesDoc = await window.api.getServices();
  currentServiceId = r.serviceId;
  window.api.setSettings({ lastServiceId: currentServiceId });
  renderSongList();
  renderServicePanel();
  $('svc-file-status').textContent = 'Opened "' + r.name + '": ' + countOf(r.songsAdded, 'new song') + ', ' +
    (r.songsReused || 0) + ' already here, ' + countOf(r.files, 'media file') + '.';
}

function initServiceFiles() {
  const status = $('svc-file-status');
  const run = async (btn, busy, work) => {
    btn.disabled = true;
    status.textContent = busy;
    try {
      const r = await work();
      if (r.error) alert(r.error);
      if (!r.ok) { status.textContent = ''; return null; }
      return r;
    } finally { btn.disabled = false; }
  };
  $('svc-save-file').addEventListener('click', async (e) => {
    const svc = currentService();
    if (!svc) return;
    const r = await run(e.target, 'Saving...', () => window.api.saveServiceFile(svc.id));
    if (r) status.textContent = 'Saved ' + r.file + '.' + (r.missing.length ? ' Not included, because they are missing here: ' + r.missing.join(', ') + '.' : '');
  });
  $('svc-open-file').addEventListener('click', async (e) => {
    const r = await run(e.target, 'Opening...', () => window.api.openServiceFile());
    if (r) await showOpenedService(r);
  });
}

function initServices() {
  initServiceFiles();
  $('svc-new').addEventListener('click', svcNew);
  $('svc-dup').addEventListener('click', () => {
    const svc = currentService();
    if (!svc) return;
    const copy = {
      id: 'svc-' + Date.now(),
      name: svc.name + ' (copy)',
      items: svc.items.map((it, i) => ({ ...it, id: 'it-' + Date.now() + '-' + i }))
    };
    servicesDoc.services.push(copy);
    currentServiceId = copy.id;
    saveServicesDoc();
    renderServicePanel();
  });
  $('svc-del').addEventListener('click', () => {
    const svc = currentService();
    if (!svc) return;
    if (!confirm('Delete "' + svc.name + '"? (Songs and media stay in your library.)')) return;
    servicesDoc.services = servicesDoc.services.filter(s => s.id !== svc.id);
    currentServiceId = servicesDoc.services.length ? servicesDoc.services[0].id : null;
    saveServicesDoc();
    renderServicePanel();
  });
  $('service-select').addEventListener('change', (e) => {
    currentServiceId = e.target.value;
    window.api.setSettings({ lastServiceId: currentServiceId });
    renderServicePanel();
  });
  $('svc-name').addEventListener('input', (e) => {
    const svc = currentService();
    if (!svc) return;
    svc.name = e.target.value;
    saveServicesDoc();
    const opt = $('service-select').querySelector('option[value="' + svc.id + '"]');
    if (opt) opt.textContent = svc.name;
  });

  $('svc-add-song').addEventListener('click', () => {
    openPicker({
      title: 'Add a song',
      rows: library.songs.map(s => ({ t: s.title, s: s.author || '', value: s })),
      onPick: (song) => svcAddItem({ type: 'song', songId: song.id, title: song.title })
    });
  });
  $('svc-add-scripture').addEventListener('click', () => {
    openPicker({
      title: 'Add scripture',
      inputMode: true,
      placeholder: 'e.g. John 3:16-18 or Psalm 23',
      rows: [],
      onInput: (text) => {
        const ref = Bible.parseRef(text);
        if (ref.error) { alert(ref.error); return; }
        svcAddItem({ type: 'scripture', ref: text, translation: bibleId });
      }
    });
  });
  $('svc-add-text').addEventListener('click', () => openTextEditor(null));
  $('svc-add-media').addEventListener('click', async () => {
    const items = await window.api.listMedia();
    openPicker({
      title: 'Add an image or video',
      rows: items.map(m => ({ t: m.name.replace(/\.[^.]+$/, ''), s: m.kind === 'video' ? 'Video' : 'Image', value: m })),
      onPick: (m) => svcAddItem({ type: 'media', name: m.name, url: m.url, kind: m.kind })
    });
  });
  $('svc-add-slides').addEventListener('click', () => {
    openPicker({
      title: 'Add slides',
      inputMode: true,
      placeholder: 'Paste a Google Slides link...',
      okLabel: 'Import Link',
      rows: [{
        t: 'Choose a file...',
        s: 'PDF, PowerPoint (.pptx / .ppt), or Keynote (.key)',
        value: 'file'
      }],
      onPick: async () => {
        const fp = await window.api.pickSlidesPdf();
        if (!fp) return;
        const hint = $('svc-hint');
        const original = hint.textContent;
        const isPdf = /\.pdf$/i.test(fp);
        if (!isPdf) hint.textContent = 'Converting presentation to slides...';
        const res = await window.api.convertSlides(fp);
        if (res.error) {
          hint.textContent = original;
          alert(res.error);
          return;
        }
        const base = fp.split('/').pop().replace(/\.[^.]+$/, '');
        importSlidesFromPath(res.pdf, base, { kind: 'file', path: fp });
      },
      onInput: async (link) => {
        const hint = $('svc-hint');
        const original = hint.textContent;
        hint.textContent = 'Downloading from Google Slides...';
        const res = await window.api.fetchGoogleSlides(link);
        if (res.error) {
          hint.textContent = original;
          alert(res.error);
          return;
        }
        importSlidesFromPath(res.pdf, res.name, { kind: 'google', url: link });
      }
    });
  });
}

// ---------- Import from WorshipTools ----------

function wtSince() {
  const months = Number($('wt-range').value);
  if (!months) return '';
  const d = new Date();
  d.setMonth(d.getMonth() - months);
  return d.toISOString().slice(0, 10);
}

function fmtBytes(n) {
  if (!n) return '';
  if (n >= 1e9) return (n / 1e9).toFixed(1) + ' GB';
  if (n >= 1e6) return Math.round(n / 1e6) + ' MB';
  return Math.max(1, Math.round(n / 1e3)) + ' KB';
}

const nf = (n) => Number(n || 0).toLocaleString();

function wtRenderMissing(list, total) {
  const box = $('wt-missing');
  if (!list || !list.length) { box.innerHTML = ''; return; }
  const kinds = { video: 'Video', image: 'Image', slides: 'Slides' };
  box.innerHTML =
    '<div class="settings-head">Files still in WorshipTools\' cloud (' + nf(total) + ')</div>' +
    '<div class="hint">WorshipTools only keeps a file on this computer once Presenter has used it. Open these services in WorshipTools Presenter so it downloads them, then press Find and Import again. Services that use them are imported without these items.</div>' +
    '<div class="wt-missing-list">' + list.map(m =>
      '<div><span title="' + escapeHtml(m.name) + '">' + escapeHtml(m.name) + '</span><span>' +
      (kinds[m.kind] || '') + (m.lastUsed ? ' · last used ' + m.lastUsed : '') + '</span></div>'
    ).join('') + '</div>';
}

async function wtRenderPreview() {
  const p = await window.api.wtPreview({ since: wtSince() });
  if (p.error) { $('wt-status').textContent = p.error; return; }
  const row = (label, n, sub) => '<span>' + label + '</span><span class="n">' + nf(n) + '</span>' + (sub ? '<span class="sub">' + sub + '</span>' : '');
  const songSub = [
    p.songs.update ? nf(p.songs.update) + ' changed since the last import' : '',
    p.songs.same ? nf(p.songs.same) + ' already up to date' : '',
    p.songs.matched ? nf(p.songs.matched) + ' already in FaithScreens by title (kept, not duplicated)' : '',
    p.songs.replacesSamples ? nf(p.songs.replacesSamples) + ' replace the sample hymn of the same name' : ''
  ].filter(Boolean).join(' · ');
  const svcSub = [
    p.services.update ? nf(p.services.update) + ' changed' : '',
    p.services.same ? nf(p.services.same) + ' already up to date' : ''
  ].filter(Boolean).join(' · ');
  const missing = p.media.missingUsed;
  $('wt-stats').innerHTML =
    row('New songs', p.songs.add, songSub) +
    row('New services', p.services.add, svcSub || (p.services.total + ' in range')) +
    row('Media files on this computer', p.media.available) +
    (missing ? row('Media still in the cloud', missing, fmtBytes(p.media.missingBytes)) : '');
  $('wt-go').disabled = !(p.songs.add + p.songs.update + p.services.add + p.services.update) && !p.media.available;
  wtRenderMissing(p.missing, missing);
}

// Decks that came in without page images (Google Slides links, or a
// PowerPoint that Presenter had not rendered) are downloaded or converted
// here, once per deck even when many services use it.
async function wtRenderPendingSlides(say) {
  const groups = new Map();
  for (const svc of servicesDoc.services) {
    for (const it of svc.items) {
      if (it.type !== 'slides' || (it.pages && it.pages.length) || !it.source) continue;
      const key = it.source.kind + ':' + (it.source.url || it.source.path);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(it);
    }
  }
  let done = 0, n = 0;
  const failed = [];
  for (const items of groups.values()) {
    const first = items[0];
    n++;
    try {
      say('Preparing slide decks, ' + n + ' of ' + groups.size + ': ' + first.name);
      const res = first.source.kind === 'google'
        ? await window.api.fetchGoogleSlides(first.source.url)
        : await window.api.convertSlides(first.source.path);
      if (res.error) throw new Error(res.error);
      const { folder, pages } = await renderSlidesPdf(res.pdf, first.name);
      for (const it of items) { it.pages = pages; it.folder = folder; }
      done++;
    } catch {
      failed.push(first.name);
    }
  }
  if (groups.size) await saveServicesDoc();
  return { done, failed };
}

async function wtImportNow() {
  const buttons = ['wt-go', 'wt-scan', 'wt-pick'].map($);
  buttons.forEach(b => { b.disabled = true; });
  $('wt-report').innerHTML = '';
  try {
    const r = await window.api.wtImport({ since: wtSince() });
    if (r.error) { $('wt-status').textContent = r.error; return; }
    await refreshLibrary();
    servicesDoc = await window.api.getServices();
    if (r.newestServiceId) currentServiceId = r.newestServiceId;
    renderServicePanel();
    const decks = await wtRenderPendingSlides((t) => { $('wt-status').textContent = t; });
    renderServicePanel();
    const lines = [
      '<b>Import finished.</b>',
      nf(r.songsAdded) + ' songs added, ' + nf(r.songsUpdated) + ' updated.',
      nf(r.servicesAdded) + ' services added, ' + nf(r.servicesUpdated) + ' updated.',
      nf(r.mediaCopied) + ' media files copied' + (r.backgrounds ? ', ' + nf(r.backgrounds) + ' songs given their WorshipTools background' : '') + '.'
    ];
    if (decks.done) lines.push(nf(decks.done) + ' slide decks downloaded or converted.');
    if (r.samplesReplaced) lines.push(nf(r.samplesReplaced) + ' sample hymns replaced by your own WorshipTools copy.');
    if (decks.failed.length) lines.push(nf(decks.failed.length) + ' slide decks could not be prepared yet (a Google Slides deck that is not shared by link, or no PowerPoint/Keynote/LibreOffice on this computer): ' + decks.failed.slice(0, 4).map(escapeHtml).join(', ') + (decks.failed.length > 4 ? '...' : '') + '. Use Refresh slides on them later.');
    if (r.itemsMissingMedia) lines.push(nf(r.itemsMissingMedia) + ' service items were left out because their file is not on this computer yet.');
    if (r.failed && r.failed.length) lines.push(nf(r.failed.length) + ' files could not be copied: ' + r.failed.slice(0, 5).map(f => escapeHtml(f.name)).join(', '));
    $('wt-report').innerHTML = lines.join('<br>');
    $('wt-status').textContent = '';
    await wtRenderPreview();
  } finally {
    buttons.forEach(b => { b.disabled = false; });
  }
}

function initImport() {
  window.api.onWtProgress((msg) => { $('wt-status').textContent = msg; });
  const scan = async (pick) => {
    $('wt-status').textContent = pick ? '' : 'Reading WorshipTools data...';
    $('wt-report').innerHTML = '';
    const r = await window.api.wtScan({ pick });
    if (r.canceled) return;
    if (r.error) {
      $('wt-status').textContent = r.error;
      $('wt-preview').style.display = 'none';
      $('wt-missing').innerHTML = '';
      return;
    }
    $('wt-status').textContent = 'Found ' + (r.accountName ? r.accountName + "'s " : '') + 'WorshipTools data: ' +
      nf(r.songs) + ' songs, ' + nf(r.services) + ' services, ' + nf(r.media) + ' media items.';
    $('wt-preview').style.display = '';
    await wtRenderPreview();
  };
  $('wt-scan').addEventListener('click', () => scan(false));
  $('wt-pick').addEventListener('click', () => scan(true));
  $('wt-range').addEventListener('change', wtRenderPreview);
  $('wt-go').addEventListener('click', wtImportNow);
}

// ---------- Tabs ----------

let settingsSub = 'media'; // remembered Settings sub-section

function activatePanel(id) {
  document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
  $('panel-' + id).classList.add('active');
  if (id === 'media') renderMedia();
  if (id === 'backups') renderBackups();
}

function initTabs() {
  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const isSettings = tab.dataset.tab === 'settings';
      $('settings-subtabs').style.display = isSettings ? 'flex' : 'none';
      activatePanel(isSettings ? settingsSub : tab.dataset.tab);
    });
  });
  document.querySelectorAll('.subtab').forEach(sub => {
    sub.addEventListener('click', () => {
      document.querySelectorAll('.subtab').forEach(s => s.classList.remove('active'));
      sub.classList.add('active');
      settingsSub = sub.dataset.sub;
      activatePanel(settingsSub);
    });
  });
}

// ---------- Keyboard ----------

function initKeyboard() {
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      if ($('picker-overlay').style.display === 'none') openQuickFind();
      return;
    }
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
    if ($('picker-overlay').style.display !== 'none' || $('arr-overlay').style.display !== 'none') {
      if (e.key === 'Escape') {
        $('picker-overlay').style.display = 'none';
        $('arr-overlay').style.display = 'none';
      }
      return;
    }
    if ($('editor-overlay').style.display !== 'none') {
      if (e.key === 'Escape') closeEditor();
      return;
    }
    switch (e.key) {
      case 'ArrowRight': case ' ': case 'ArrowDown': case 'PageDown':
        e.preventDefault(); nextSlide(); break;
      case 'ArrowLeft': case 'ArrowUp': case 'PageUp':
        e.preventDefault(); prevSlide(); break;
      case 'b': case 'B': toggleBlank(); break;
      case 'n': case 'N': toggleBlack(); break;
      case 'l': case 'L': toggleLogo(); break;
    }
  });
}

function toggleBlank() {
  if (mode === 'blank') {
    mode = (prevMode === 'media' && currentMedia) ? 'media' : (liveIndex >= 0 ? 'slide' : 'clear');
  } else {
    prevMode = mode;
    mode = 'blank';
  }
  pushState();
}

function toggleBlack() {
  if (mode === 'black') {
    mode = (prevMode === 'media' && !currentMedia) ? 'clear' : (prevMode || 'clear');
  } else {
    prevMode = mode;
    mode = 'black';
  }
  pushState();
}

// Clear to Logo: the classic pre-service / "be right back" screen.
function toggleLogo() {
  if (mode === 'logo') {
    mode = (prevMode === 'logo') ? 'clear' : (prevMode || 'clear');
    if (mode === 'media' && !currentMedia) mode = 'clear';
  } else {
    if (!settings.theme.logo || !settings.theme.logo.url) {
      alert('Pick a logo image first: Settings > Outputs > Logo image.');
      return;
    }
    prevMode = mode;
    mode = 'logo';
  }
  pushState();
}

// ---------- Timer (shown on the stage display) ----------

// "5" = 5-minute countdown; "9:30" = countdown to the next 9:30 on the clock.
function startCountdownFromInput() {
  const raw = $('timer-input').value.trim();
  if (!raw) { $('timer-input').focus(); return; }
  let endsAt;
  const timeMatch = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (timeMatch) {
    const t = new Date();
    t.setHours(parseInt(timeMatch[1], 10), parseInt(timeMatch[2], 10), 0, 0);
    if (t.getTime() <= Date.now()) t.setDate(t.getDate() + 1);
    endsAt = t.getTime();
  } else {
    const mins = parseFloat(raw);
    if (isNaN(mins) || mins <= 0) { alert('Enter minutes (e.g. 5) or a time (e.g. 9:30).'); return; }
    endsAt = Date.now() + mins * 60000;
  }
  activeTimer = { kind: 'countdown', endsAt, targets: timerTargets(), label: $('timer-label').value.trim() };
  pushState();
}

function timerTargets() {
  return { stage: $('timer-t-stage').checked, main: $('timer-t-main').checked };
}

function startElapsedTimer() {
  activeTimer = { kind: 'elapsed', startedAt: Date.now(), targets: timerTargets(), label: $('timer-label').value.trim() };
  pushState();
}

function clearTimer() {
  activeTimer = null;
  pushState();
}

// ---------- Loop (auto-advance, e.g. pre-service announcements) ----------

function setLoop(on) {
  if (loopTimerId) { clearInterval(loopTimerId); loopTimerId = null; }
  if (on) {
    const secs = Math.max(2, parseInt($('loop-secs').value, 10) || 8);
    loopTimerId = setInterval(() => {
      if (deck.length > 1 && (mode === 'slide' || mode === 'media')) {
        goLive((liveIndex + 1) % deck.length);
      }
    }, secs * 1000);
  }
  $('btn-loop').textContent = on ? 'Loop: On' : 'Loop: Off';
  $('btn-loop').classList.toggle('live-on', !!on);
}

// Play a media item fullscreen on ALL outputs (pressing play again stops it).
function playMedia(item) {
  if (mode === 'media' && currentMedia && currentMedia.name === item.name) {
    currentMedia = null;
    mode = (liveIndex >= 0) ? 'slide' : 'clear';
  } else {
    currentMedia = { kind: item.kind, url: item.url, name: item.name };
    mode = 'media';
  }
  pushState();
  renderMedia();
}

// ---------- Outputs (auto-open) ----------

function syncPowerChips() {
  for (const key of ['main', 'stage', 'stream']) {
    $('pw-' + key).classList.toggle('on', !!outputsEnabled[key]);
    $('pw-' + key).classList.toggle('off', !outputsEnabled[key]);
  }
}

async function initOutput() {
  // Outputs open automatically the first time something goes live; there is
  // no open/close button. If the operator closes an output window by hand,
  // its chip flips off so we don't fight them - the chip turns it back on.
  window.api.onOutputStatus((s) => {
    if (s.open === false && s.which && outputsEnabled[s.which]) {
      outputsEnabled[s.which] = false;
      syncPowerChips();
      pushState();
    }
  });

  const info = await window.api.displaysInfo();
  $('output-status').textContent = info.hasExternal
    ? 'Second display detected. Outputs open automatically when something goes live.'
    : 'No second display detected. Outputs will open as windows when something goes live.';
}

// ---------- Util ----------

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---------- Notices, backups, crash recovery ----------

function showNotice(n) {
  const box = $('notices');
  const el = document.createElement('div');
  el.className = 'notice ' + n.level;
  const text = document.createElement('span');
  text.textContent = n.text;
  const close = document.createElement('button');
  close.className = 'small';
  close.textContent = 'OK';
  close.addEventListener('click', () => el.remove());
  el.append(text, close);
  box.appendChild(el);
  if (n.level === 'ok') setTimeout(() => el.remove(), 8000);
}

async function initNotices() {
  if (window.api.platform !== 'darwin') $('key-find').textContent = 'Ctrl K';
  window.api.onNotice((n) => { showNotice(n); window.api.getNotices(); });
  for (const n of await window.api.getNotices()) if (n.level !== 'ok') showNotice(n);
  window.api.onDisplaysChanged(() => refreshDisplayChoices());
}

// After a crash of this window only: back to the slide that is on screen.
async function restoreSession() {
  const s = await window.api.recoverSession();
  if (!s) return;
  deck = s.deck || [];
  liveIndex = s.liveIndex;
  mode = s.mode;
  prevMode = s.prevMode;
  currentMedia = s.currentMedia;
  activeMessage = s.activeMessage;
  activeTimer = s.activeTimer;
  Object.assign(outputsEnabled, s.outputsEnabled);
  currentSong = library.songs.find(x => x.id === s.songId) || null;
  if (servicesDoc.services.some(x => x.id === s.currentServiceId)) currentServiceId = s.currentServiceId;
  selectedServiceItemId = s.selectedServiceItemId;
  currentArrangement = s.currentArrangement;
  $('deck-title').textContent = s.title;
  $('deck-sub').textContent = s.sub;
  if (activeMessage) $('msg-text').value = activeMessage.text;
  renderServicePanel();
  syncPowerChips();
}

const BACKUP_REASONS = {
  launch: 'App opened', auto: 'Automatic', manual: 'Made by you', 'before-import': 'Before an import',
  'before-delete': 'Before deleting a song', 'before-restore': 'Before a restore'
};

const countOf = (n, word) => (n || 0) + ' ' + word + (n === 1 ? '' : 's');

async function renderBackups() {
  const { backups, folder, lastCopy } = await window.api.listBackups();
  $('bk-folder').textContent = folder
    ? folder + (lastCopy ? ' (last copied ' + new Date(lastCopy).toLocaleString() + ')' : ' (not copied yet)')
    : 'Not set. If this computer breaks, its backups go with it.';
  $('bk-clear').style.display = folder ? '' : 'none';
  const list = $('bk-list');
  list.innerHTML = '';
  for (const b of backups) {
    const row = document.createElement('div');
    row.className = 'bk-row';
    const info = document.createElement('div');
    const when = document.createElement('div');
    when.textContent = new Date(b.time).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const what = document.createElement('div');
    what.className = 'hint';
    what.textContent = (BACKUP_REASONS[b.reason] || 'Backup') + ' · ' + countOf(b.songs, 'song') + ', ' + countOf(b.services, 'service');
    info.append(when, what);
    const btn = document.createElement('button');
    btn.className = 'small';
    btn.textContent = 'Restore';
    btn.addEventListener('click', async () => {
      if (!confirm('Go back to ' + when.textContent + '?\n\nYour songs, services and theme will return to how they were then. What you have now is backed up first, so you can undo this. Do not do this during a service.')) return;
      const r = await window.api.restoreBackup(b.id);
      if (r.error) { alert('Restore failed: ' + r.error); return; }
      location.reload();
    });
    row.append(info, btn);
    list.appendChild(row);
  }
  if (!backups.length) list.innerHTML = '<div class="hint">No backups yet.</div>';
}

function initBackups() {
  const say = (r) => {
    $('bk-status').textContent = !r ? '' : r.error ? 'Problem: ' + r.error : 'Copied to the second place (' + r.files + ' new media files).';
    renderBackups();
  };
  $('bk-now').addEventListener('click', async () => {
    $('bk-status').textContent = 'Backing up...';
    const r = await window.api.backupNow();
    say(r.copy);
    if (!r.copy) $('bk-status').textContent = r.id ? 'Backed up.' : 'Nothing has changed since the last backup.';
  });
  $('bk-choose').addEventListener('click', async () => {
    $('bk-status').textContent = 'Copying...';
    say(await window.api.chooseBackupFolder());
  });
  $('bk-clear').addEventListener('click', async () => { await window.api.clearBackupFolder(); say(null); });
  $('bk-from').addEventListener('click', async () => {
    const r = await window.api.restoreFromFolder();
    if (r.error) alert(r.error);
    if (r.ok) location.reload();
  });
}

// ---------- Boot ----------

(async function boot() {
  settings = await window.api.getSettings();
  await refreshLibrary();
  await initBible();
  servicesDoc = await window.api.getServices();
  if (servicesDoc.services.length) {
    // Reopen whatever was last in use, not just the first service.
    const last = settings.lastServiceId;
    currentServiceId = servicesDoc.services.some(s => s.id === last) ? last : servicesDoc.services[0].id;
  }
  initServices();
  renderServicePanel();
  initTabs();
  initThemeForm();
  await initOutputsPanel();
  initImport();
  initKeyboard();
  await initOutput();
  await restoreSession();
  renderDeck();
  pushState();
  initNotices();
  initBackups();

  $('song-search').addEventListener('input', renderSongList);
  $('btn-new-song').addEventListener('click', () => openEditor(null));

  // Sheet-music notation manager: attach one image per section, keyed by
  // section label so lyric edits don't lose the mapping.
  function openNotationManager() {
    if (!currentSong) return;
    const song = currentSong;
    song.notation = song.notation || {};
    const labels = [...new Set(song.sections.map(s => s.label))];
    const rows = labels.map(l => ({
      t: l,
      s: song.notation[l] ? 'Has sheet music - click to replace' : 'No image - click to add',
      value: { action: 'set', label: l }
    }));
    for (const l of labels.filter(l => song.notation[l])) {
      rows.push({ t: 'Remove image from ' + l, s: '', value: { action: 'clear', label: l } });
    }
    openPicker({
      title: 'Sheet music for "' + song.title + '"',
      rows,
      onPick: async (v) => {
        if (v.action === 'set') {
          const url = await window.api.pickNotation(song.id);
          if (url) song.notation[v.label] = url;
        } else {
          delete song.notation[v.label];
        }
        await window.api.saveSong(song);
        $('btn-song-notation').textContent = Object.keys(song.notation).length ? 'Notation ✓' : 'Notation';
        if (currentSong === song) {
          const wasLive = liveIndex;
          deck = songToDeck(song);
          liveIndex = Math.min(wasLive, deck.length - 1);
          renderDeck();
          pushState();
        }
        openNotationManager(); // stay open for the next section
      }
    });
  }
  $('arr-select').addEventListener('change', (e) => applyArrangement(e.target.value));
  $('arr-edit').addEventListener('click', openArrangementEditor);
  $('btn-song-notation').addEventListener('click', openNotationManager);

  // Per-song background: overrides the global default for this song only.
  $('btn-song-bg').addEventListener('click', async () => {
    if (!currentSong) return;
    const items = await window.api.listMedia();
    openPicker({
      title: 'Background for "' + currentSong.title + '"',
      rows: [
        { t: 'Use global default', s: 'Follow the starred background from Settings > Media', value: 'global' },
        ...items.map(m => ({ t: m.name.replace(/\.[^.]+$/, ''), s: m.kind === 'video' ? 'Video' : 'Image', value: m }))
      ],
      onPick: async (v) => {
        if (v === 'global') delete currentSong.background;
        else currentSong.background = { type: v.kind, value: v.name, url: v.url };
        await window.api.saveSong(currentSong);
        $('btn-song-bg').textContent = currentSong.background ? 'Background ✓' : 'Background';
        pushState();
      }
    });
  });
  $('btn-edit-song').addEventListener('click', () => currentSong && openEditor(currentSong));
  $('btn-delete-song').addEventListener('click', async () => {
    if (!currentSong) return;
    if (!confirm('Delete "' + currentSong.title + '" from the library?')) return;
    await window.api.deleteSong(currentSong.id);
    currentSong = null;
    deck = [];
    liveIndex = -1;
    $('deck-title').textContent = 'Nothing selected';
    $('deck-sub').textContent = '';
    $('btn-edit-song').style.display = 'none';
    $('btn-delete-song').style.display = 'none'; $('btn-song-bg').style.display = 'none'; $('btn-song-notation').style.display = 'none'; renderArrangementControl(null);
    await refreshLibrary();
    renderDeck();
    if (mode === 'slide') { mode = 'clear'; pushState(); }
  });
  // Desktop: save the song list for planners. Planner: open that file.
  if (window.api.planner) $('btn-songs-file').textContent = 'Open songs file...';
  $('btn-songs-file').addEventListener('click', async () => {
    const r = await window.api.songsFile();
    if (r.error) alert(r.error);
    if (!r.ok) return;
    $('songs-file-status').textContent = r.message;
    await refreshLibrary();
  });
  $('btn-import-songs').addEventListener('click', async () => {
    const res = await window.api.importSongs();
    await refreshLibrary();
    let msg = res.imported + ' song' + (res.imported === 1 ? '' : 's') + ' imported.';
    if (res.failed && res.failed.length) {
      msg += '\n\nSkipped:\n' + res.failed.map(f => '• ' + f.file + ': ' + f.reason).join('\n');
    }
    if (res.imported > 0 || (res.failed && res.failed.length)) alert(msg);
  });

  $('btn-bible-go').addEventListener('click', bibleGo);
  $('bible-ref').addEventListener('keydown', (e) => { if (e.key === 'Enter') bibleGo(); });

  $('btn-import-media').addEventListener('click', async () => {
    await window.api.importMedia();
    renderMedia();
  });
  $('btn-bg-none').addEventListener('click', async () => {
    // Clear the media default: plain color becomes the global background.
    settings = await window.api.setSettings({ theme: { background: { type: 'color', value: '#000000' } } });
    pushState();
    renderMedia();
  });

  // Per-output power toggles: same button turns an output off and back on.
  // Turning one on also reopens its window if it was closed.
  for (const key of ['main', 'stage', 'stream']) {
    $('pw-' + key).addEventListener('click', async () => {
      outputsEnabled[key] = !outputsEnabled[key];
      syncPowerChips();
      if (outputsEnabled[key] && (mode === 'slide' || mode === 'media')) {
        await window.api.openOutput(key);
      }
      pushState();
    });
  }

  // Message to any combination of outputs.
  const msgTargets = () => ({
    main: $('msg-t-main').checked,
    stage: $('msg-t-stage').checked,
    stream: $('msg-t-stream').checked
  });
  $('msg-show').addEventListener('click', () => {
    const text = $('msg-text').value.trim();
    if (!text) { $('msg-text').focus(); return; }
    activeMessage = { text, targets: msgTargets() };
    $('msg-show').classList.add('msg-live');
    $('msg-show').textContent = 'Update Message';
    pushState();
  });
  $('msg-clear').addEventListener('click', () => {
    activeMessage = null;
    $('msg-show').classList.remove('msg-live');
    $('msg-show').textContent = 'Show Message';
    pushState();
  });
  $('msg-text').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('msg-show').click(); });

  $('btn-hide-text').addEventListener('click', toggleBlank);
  $('btn-black').addEventListener('click', toggleBlack);
  $('btn-logo').addEventListener('click', toggleLogo);
  $('btn-prev').addEventListener('click', prevSlide);
  $('btn-next').addEventListener('click', nextSlide);

  // Timer + loop controls
  $('timer-start').addEventListener('click', startCountdownFromInput);
  $('timer-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') startCountdownFromInput(); });
  $('timer-elapsed').addEventListener('click', startElapsedTimer);
  $('timer-clear').addEventListener('click', clearTimer);
  $('btn-loop').addEventListener('click', () => setLoop(!loopTimerId));
  $('loop-secs').addEventListener('change', () => { if (loopTimerId) setLoop(true); });

  // Remote control API commands (Stream Deck / Companion / phone browser)
  window.api.onRemoteCommand(({ cmd, params }) => {
    params = params || {};
    switch (cmd) {
      case 'next': nextSlide(); break;
      case 'previous': prevSlide(); break;
      case 'blank': if (mode !== 'blank') { prevMode = mode; mode = 'blank'; pushState(); } break;
      case 'black': if (mode !== 'black') { prevMode = mode; mode = 'black'; pushState(); } break;
      case 'clear': currentMedia = null; mode = 'clear'; pushState(); break;
      case 'logo':
        if (mode !== 'logo' && settings.theme.logo && settings.theme.logo.url) {
          prevMode = mode; mode = 'logo'; pushState();
        }
        break;
      case 'message':
        activeMessage = params.text
          ? { text: params.text, targets: { main: !!params.main, stage: !!params.stage, stream: !!params.stream } }
          : null;
        if (activeMessage) $('msg-text').value = activeMessage.text;
        pushState();
        break;
      case 'messageClear': activeMessage = null; pushState(); break;
      case 'timerCountdown':
        activeTimer = { kind: 'countdown', endsAt: Date.now() + (params.minutes || 5) * 60000 };
        pushState();
        break;
      case 'timerElapsed': startElapsedTimer(); break;
      case 'timerClear': clearTimer(); break;
    }
  });
  window.api.onRemoteStatus((s) => {
    $('remote-status').textContent = s.running
      ? 'Running. On this computer: http://127.0.0.1:' + s.port + '/v1/next' +
        (s.host === '0.0.0.0' ? '. On other devices: http://<this computer\'s IP>:' + s.port + '/v1/next?key=' + s.key : '')
      : 'Remote API problem: ' + (s.error || 'stopped');
  });

  $('ed-cancel').addEventListener('click', closeEditor);
  $('ed-save').addEventListener('click', saveEditor);
  window.appReady = true; // the app tests wait for this
})();
