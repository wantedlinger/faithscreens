// Stage display (confidence monitor): current slide big, next slide preview,
// clock, and a badge showing what the congregation is actually seeing.
//
// Unlike the main and stream outputs, the stage display KEEPS showing the
// current lyrics when the operator blanks or blacks the main screen - the
// band still needs the words. The badge tells the team what's public.

const clockEl = document.getElementById('clock');
const sectionEl = document.getElementById('section-label');
const badgeEl = document.getElementById('status-badge');
const currentEl = document.getElementById('current');
const nextWrap = document.getElementById('next-wrap');
const nextTitle = document.getElementById('next-title');
const nextText = document.getElementById('next-text');
const msgBanner = document.getElementById('msg-banner');
const offLayer = document.getElementById('off-layer');

const timerEl = document.getElementById('timer-el');
let timerState = null;

function tickTimer() {
  // The operator can send a timer to the stage, the main screen, or both.
  if (!timerState || (timerState.targets && timerState.targets.stage === false)) {
    timerEl.textContent = '';
    timerEl.classList.remove('warn');
    return;
  }
  let ms = timerState.kind === 'countdown'
    ? timerState.endsAt - Date.now()
    : Date.now() - timerState.startedAt;
  const overrun = timerState.kind === 'countdown' && ms < 0;
  ms = Math.abs(ms);
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  timerEl.textContent = (overrun ? '-' : '') + (h > 0 ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
  timerEl.classList.toggle('warn',
    timerState.kind === 'countdown' && (timerState.endsAt - Date.now()) < 60000);
}
setInterval(tickTimer, 500);

function tickClock() {
  const d = new Date();
  const h = d.getHours();
  const hh = ((h % 12) || 12);
  clockEl.textContent = hh + ':' + String(d.getMinutes()).padStart(2, '0') +
    (h < 12 ? ' AM' : ' PM');
}
tickClock();
setInterval(tickClock, 5000);

function fitCurrent() {
  let size = Math.round(window.innerHeight * 0.085);
  currentEl.style.fontSize = size + 'px';
  let guard = 40;
  while (guard-- > 0 && size > 16 && currentEl.scrollHeight > currentEl.clientHeight) {
    size = Math.floor(size * 0.92);
    currentEl.style.fontSize = size + 'px';
  }
}

let lastState = null;

function render(state) {
  lastState = state;
  const { mode, slide, next, media, outputs, message } = state || {};
  const enabled = !outputs || outputs.stage !== false;

  offLayer.style.display = enabled ? 'none' : 'flex';
  if (!enabled) { msgBanner.style.display = 'none'; return; }

  // Per-output content settings
  const prefs = (state && state.outputPrefs && state.outputPrefs.stage) || {};
  clockEl.style.visibility = prefs.showClock === false ? 'hidden' : 'visible';
  nextWrap.style.display = prefs.showNext === false ? 'none' : '';

  const showMsg = message && message.targets && message.targets.stage;
  msgBanner.style.display = showMsg ? 'block' : 'none';
  if (showMsg) msgBanner.textContent = message.text;

  timerState = (state && state.timer) || null;
  tickTimer();

  // Badge reflects what the congregation sees on the main output.
  if (mode === 'logo') { badgeEl.textContent = 'LOGO'; badgeEl.className = 'warn'; }
  else if (mode === 'media' && media) { badgeEl.textContent = 'MEDIA'; badgeEl.className = 'live'; }
  else if (mode === 'slide' && slide) { badgeEl.textContent = 'LIVE'; badgeEl.className = 'live'; }
  else if (mode === 'blank') { badgeEl.textContent = 'TEXT HIDDEN'; badgeEl.className = 'warn'; }
  else if (mode === 'black') { badgeEl.textContent = 'BLACK'; badgeEl.className = 'warn'; }
  else { badgeEl.textContent = 'CLEAR'; badgeEl.className = ''; }

  if (mode === 'media' && media) {
    // Show the playing media (muted here - audio belongs to the main output).
    sectionEl.textContent = (media.name || 'Media').replace(/\.[^.]+$/, '');
    currentEl.textContent = '';
    currentEl.classList.remove('empty');
    const el = media.kind === 'video' ? document.createElement('video') : document.createElement('img');
    el.src = media.url;
    if (media.kind === 'video') { el.autoplay = true; el.loop = true; el.muted = true; el.playsInline = true; }
    currentEl.appendChild(el);
  } else if (slide && slide.notation && prefs.showNotation !== false) {
    // Sheet music for the musicians: image on a white card, big.
    sectionEl.textContent = slide.label || '';
    currentEl.textContent = '';
    currentEl.classList.remove('empty');
    const card = document.createElement('div');
    card.style.cssText = 'background:#fff; border-radius:12px; padding:2vh 2vw; max-width:96%; max-height:100%; display:flex; align-items:center; justify-content:center; margin:0 auto;';
    const img = document.createElement('img');
    img.src = slide.notation;
    img.style.cssText = 'max-width:100%; max-height:100%; object-fit:contain;';
    card.appendChild(img);
    currentEl.appendChild(card);
  } else if (slide && slide.lines && slide.lines.length) {
    sectionEl.textContent = slide.label || '';
    currentEl.textContent = slide.lines.join('\n');
    currentEl.classList.remove('empty');
  } else {
    sectionEl.textContent = '';
    currentEl.textContent = 'Nothing selected';
    currentEl.classList.add('empty');
  }
  fitCurrent();

  if (next && next.isMedia) {
    nextTitle.innerHTML = 'Next &nbsp;<span></span>';
    nextTitle.querySelector('span').textContent = next.label || 'Media';
    nextText.textContent = '[ Media ]';
    nextWrap.style.visibility = 'visible';
  } else if (next && next.lines && next.lines.length) {
    nextTitle.innerHTML = 'Next &nbsp;<span></span>';
    nextTitle.querySelector('span').textContent = next.label || '';
    nextText.textContent = next.lines.join('\n');
    nextWrap.style.visibility = 'visible';
  } else {
    nextTitle.textContent = 'Next';
    nextText.textContent = slide ? 'End of slides' : '';
    nextWrap.style.visibility = slide ? 'visible' : 'hidden';
  }
}

window.api.onRender(render);
window.addEventListener('resize', () => { if (lastState) render(lastState); });
