// Output window renderer: receives { mode, slide, theme, background } from
// the main process and paints it fullscreen.

const bgLayer = document.getElementById('bg-layer');
const bgVideo = document.getElementById('bg-video');
const textLayer = document.getElementById('text-layer');
const slideText = document.getElementById('slide-text');
const metaLine = document.getElementById('meta-line');
const blackLayer = document.getElementById('black-layer');
const msgBanner = document.getElementById('msg-banner');
const timerLayer = document.getElementById('timer-layer');
const timerLabelMain = document.getElementById('timer-label-main');
const timerValue = document.getElementById('timer-value');
let timerState = null;
let timerCompact = false;   // small readout while lyrics are on screen
let timerAllowed = true;    // output on, and not blacked out

// The countdown the congregation sees before the service starts. Driven by
// absolute timestamps so it never drifts, and ticked locally.
function tickTimer() {
  const on = timerAllowed && timerState && timerState.targets && timerState.targets.main;
  if (!on) { timerLayer.style.display = 'none'; return; }
  let ms = timerState.kind === 'countdown'
    ? timerState.endsAt - Date.now()
    : Date.now() - timerState.startedAt;
  const overrun = timerState.kind === 'countdown' && ms < 0;
  ms = Math.abs(ms);
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  timerValue.textContent = (overrun ? '-' : '') + (h > 0 ? h + ':' : '') + mm + ':' + String(sec).padStart(2, '0');
  timerValue.classList.toggle('warn',
    timerState.kind === 'countdown' && (timerState.endsAt - Date.now()) < 60000);
  timerLabelMain.textContent = timerState.label || '';
  timerLabelMain.style.display = timerState.label ? '' : 'none';
  timerLayer.classList.toggle('corner', timerCompact);
  timerLayer.style.display = 'flex';
}
setInterval(tickTimer, 250);

const notationBand = document.getElementById('notation-band');
const notationImg = document.getElementById('notation-img');

function applyBackground(background) {
  const bg = background || { type: 'color', value: '#000000' };
  if (bg.type === 'video' && bg.url) {
    bgLayer.style.backgroundImage = 'none';
    bgLayer.style.backgroundColor = '#000';
    if (bgVideo.getAttribute('src') !== bg.url) {
      bgVideo.setAttribute('src', bg.url);
      bgVideo.play().catch(() => {});
    }
    bgVideo.style.display = 'block';
  } else if (bg.type === 'image' && bg.url) {
    bgVideo.style.display = 'none';
    bgVideo.removeAttribute('src');
    bgLayer.style.backgroundColor = '#000';
    bgLayer.style.backgroundImage = 'url("' + bg.url + '")';
  } else {
    bgVideo.style.display = 'none';
    bgVideo.removeAttribute('src');
    bgLayer.style.backgroundImage = 'none';
    bgLayer.style.backgroundColor = bg.value || '#000000';
  }
}

function applyTheme(theme) {
  const t = theme || {};
  slideText.style.fontFamily = t.fontFamily ? '"' + t.fontFamily + '", sans-serif' : 'sans-serif';
  slideText.style.fontWeight = t.fontWeight || 600;
  slideText.style.color = t.textColor || '#ffffff';
  slideText.style.textAlign = t.align || 'center';
  slideText.style.lineHeight = t.lineHeight || 1.35;
  slideText.style.textTransform = t.textTransform || 'none';
  slideText.style.textShadow = t.textShadow !== false ? '0 4px 24px rgba(0,0,0,.85), 0 1px 4px rgba(0,0,0,.6)' : 'none';
  const valign = t.valign || 'center';
  slideText.style.justifyContent = valign === 'top' ? 'flex-start' : valign === 'bottom' ? 'flex-end' : 'center';
}

function fitText(baseSize) {
  // Start at the theme size and shrink until the text fits vertically.
  let size = baseSize;
  slideText.style.fontSize = size + 'px';
  let guard = 40;
  while (guard-- > 0 && size > 18 && slideText.scrollHeight > slideText.clientHeight) {
    size = Math.floor(size * 0.92);
    slideText.style.fontSize = size + 'px';
  }
}

let lastSlideHtml = '';
let swapTimer = null;

// Duration of one fade leg (out or in). The full slide swap is two legs.
// Anything other than 'cut' (including legacy stored speed values) fades.
function fadeMs(theme) {
  return (theme && theme.transition === 'cut') ? 0 : 190;
}

function render(state) {
  const { mode, slide, theme, background, media, outputs, message } = state || {};
  const enabled = !outputs || outputs.main !== false;
  applyTheme(theme);

  // Fade speeds animate text swaps, backgrounds, and black; Cut is instant.
  const ms = fadeMs(theme);
  const fade = ms > 0;
  textLayer.style.transitionDuration = ms + 'ms';
  bgLayer.style.transitionDuration = ms + 'ms';
  blackLayer.style.transitionDuration = ms + 'ms';

  timerState = state && state.timer;
  timerAllowed = enabled && mode !== 'black';
  // While lyrics are up the countdown steps aside into the lower corner.
  timerCompact = mode === 'slide' && !!(slide && slide.lines && slide.lines.length);
  tickTimer();

  // Output turned off: go black, silence any video, show nothing else.
  if (!enabled) {
    blackLayer.style.opacity = 1;
    textLayer.classList.add('hidden');
    msgBanner.style.display = 'none';
    bgVideo.muted = true;
    if (!bgVideo.paused) bgVideo.pause();
    return;
  }
  if (bgVideo.paused && bgVideo.getAttribute('src')) bgVideo.play().catch(() => {});

  // A playing media cue takes over the whole screen (audio unmuted here,
  // since the main output feeds the house). Logo mode shows the logo image
  // letterboxed on black.
  if (mode === 'logo' && state.logo && state.logo.url) {
    applyBackground({ type: 'image', url: state.logo.url });
    bgLayer.style.backgroundSize = 'contain';
    bgLayer.style.backgroundRepeat = 'no-repeat';
    bgLayer.style.backgroundColor = '#000';
    bgVideo.muted = true;
  } else if (mode === 'media' && media) {
    bgLayer.style.backgroundSize = 'cover';
    bgLayer.style.backgroundRepeat = '';
    applyBackground({ type: media.kind, url: media.url });
    bgVideo.muted = false;
  } else {
    bgLayer.style.backgroundSize = 'cover';
    bgLayer.style.backgroundRepeat = '';
    applyBackground(background);
    bgVideo.muted = true;
  }

  // Persistent watermark (e.g. church logo in a corner)
  const wm = document.getElementById('watermark');
  const wmPrefs = (state.outputPrefs && state.outputPrefs.main) || {};
  if (wmPrefs.watermark && wmPrefs.watermark.url && mode !== 'black') {
    if (wm.getAttribute('src') !== wmPrefs.watermark.url) wm.src = wmPrefs.watermark.url;
    const c = wmPrefs.watermarkCorner || 'tr';
    wm.style.top = c[0] === 't' ? '3vh' : '';
    wm.style.bottom = c[0] === 'b' ? '3vh' : '';
    wm.style.left = c[1] === 'l' ? '3vh' : '';
    wm.style.right = c[1] === 'r' ? '3vh' : '';
    wm.style.display = 'block';
  } else {
    wm.style.display = 'none';
  }

  blackLayer.style.opacity = mode === 'black' ? 1 : 0;

  const showMsg = message && message.targets && message.targets.main;
  msgBanner.style.display = showMsg ? 'block' : 'none';
  if (showMsg) msgBanner.textContent = message.text;

  // Sheet-music band: shown when the slide carries notation and this output
  // has notation enabled. Lyrics text moves into the space above the band.
  const prefs = (state.outputPrefs && state.outputPrefs.main) || {};
  const showNotation = mode === 'slide' && slide && slide.notation && prefs.showNotation !== false;
  notationBand.style.display = showNotation ? 'flex' : 'none';
  if (showNotation && notationImg.getAttribute('src') !== slide.notation) {
    notationImg.src = slide.notation;
  }
  textLayer.style.inset = showNotation ? '0 0 34vh 0' : '0';

  if (mode === 'slide' && slide && slide.lines && slide.lines.length) {
    const html = slide.lines
      .map(l => '<span class="line">' + escapeHtml(l) + '</span>')
      .join('');
    const caption = (state.captions && state.captions.main) || '';
    const apply = () => {
      slideText.innerHTML = html;
      lastSlideHtml = html;
      metaLine.textContent = caption;
      textLayer.classList.remove('hidden');
      // Scale relative to window height so it looks the same on any projector.
      const base = Math.round(((theme && theme.fontSize) || 64) * (window.innerHeight / 1080));
      fitText(Math.max(base, 20));
    };
    clearTimeout(swapTimer);
    const changed = html !== lastSlideHtml;
    if (fade && changed && !textLayer.classList.contains('hidden')) {
      // Fade the old lines out, then the new ones in.
      textLayer.classList.add('hidden');
      swapTimer = setTimeout(apply, ms);
    } else {
      apply();
    }
  } else {
    // 'blank' and 'clear': background stays, text hidden.
    clearTimeout(swapTimer);
    textLayer.classList.add('hidden');
  }
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

window.api.onRender(render);
window.addEventListener('resize', () => {
  // Re-fit current text on window/display changes.
  const size = parseInt(slideText.style.fontSize || '64', 10);
  if (!textLayer.classList.contains('hidden')) fitText(size);
});
