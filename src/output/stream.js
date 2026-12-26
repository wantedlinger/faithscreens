// Stream output: renders lyrics/scripture as a lower third for livestream
// capture (OBS window capture, or chroma key on the background color).
//
// Rules:
// - Only text slides appear here. Backgrounds, photos, and videos shown on
//   the main output are NEVER drawn - if the main screen is showing a photo
//   with no lyrics (text hidden / cleared), the lower third hides itself.
// - 'black' on the main output also clears the lower third.

const third = document.getElementById('third');
const thirdText = document.getElementById('third-text');
const thirdMeta = document.getElementById('third-meta');
let lastThirdText = '';
let thirdSwapTimer = null;

// Duration of one fade leg, matching the main output.
function fadeMs(theme) {
  return (theme && theme.transition === 'cut') ? 0 : 190;
}
const mediaLayer = document.getElementById('media-layer');
const mediaImg = document.getElementById('media-img');
const mediaVid = document.getElementById('media-vid');
const msgBanner = document.getElementById('msg-banner');

function showMedia(media, fit) {
  mediaImg.style.objectFit = fit || 'cover';
  if (media && media.kind === 'video') {
    mediaImg.style.display = 'none';
    if (mediaVid.getAttribute('src') !== media.url) mediaVid.setAttribute('src', media.url);
    mediaVid.style.display = 'block';
    mediaVid.play().catch(() => {});
    mediaLayer.style.display = 'block';
  } else if (media) {
    mediaVid.style.display = 'none';
    mediaVid.removeAttribute('src');
    if (mediaImg.getAttribute('src') !== media.url) mediaImg.src = media.url;
    mediaImg.style.display = 'block';
    mediaLayer.style.display = 'block';
  } else {
    mediaLayer.style.display = 'none';
    mediaVid.style.display = 'none';
    mediaVid.removeAttribute('src');
    mediaImg.style.display = 'none';
  }
}

function render(state) {
  const { mode, slide, theme, media, outputs, message } = state || {};
  const t = (theme && theme.stream) || {};
  const base = theme || {};
  const enabled = !outputs || outputs.stream !== false;

  const bgColor = t.bgColor || '#000000';
  const chroma = bgColor.toLowerCase() !== '#000000';
  document.body.style.background = bgColor;
  // Chroma keying needs a clean, uniform key color: no gradient band (it
  // tints the key) and no shadow or outline at all - just the bare text, so
  // nothing mixes with the key color.
  third.classList.toggle('band', !chroma && t.band !== false);
  thirdText.style.textShadow = chroma ? 'none' : '0 2px 12px rgba(0,0,0,.9)';
  thirdMeta.style.textShadow = chroma ? 'none' : '';

  // Output turned off: nothing but the key color.
  if (!enabled) {
    third.classList.remove('visible');
    showMedia(null);
    msgBanner.style.display = 'none';
    document.getElementById('notation-band').style.display = 'none';
    return;
  }

  // A deliberately played media cue shows on every output, this one included.
  // (Backgrounds behind lyrics still never appear here.) Logo mode shows the
  // logo letterboxed on black.
  if (mode === 'logo' && state.logo && state.logo.url) {
    showMedia({ kind: 'image', url: state.logo.url }, 'contain');
  } else {
    showMedia(mode === 'media' && media ? media : null);
  }

  // Persistent watermark
  const wm = document.getElementById('watermark');
  const wmPrefs = (state.outputPrefs && state.outputPrefs.stream) || {};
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

  const showMsg = message && message.targets && message.targets.stream;
  msgBanner.style.display = showMsg ? 'block' : 'none';
  if (showMsg) msgBanner.textContent = message.text;

  thirdText.style.fontFamily = base.fontFamily ? '"' + base.fontFamily + '", sans-serif' : 'sans-serif';
  thirdText.style.fontWeight = base.fontWeight || 600;
  thirdText.style.textTransform = base.textTransform || 'none';
  const size = Math.round((t.fontSize || 44) * (window.innerHeight / 1080));
  thirdText.style.fontSize = Math.max(size, 12) + 'px';

  // Fade or cut, following the global transition setting and speed.
  const ms = fadeMs(base);
  const fade = ms > 0;
  third.style.transitionDuration = ms + 'ms';

  // Sheet music replaces the text lower third when the slide carries it.
  const nBand = document.getElementById('notation-band');
  const nImg = document.getElementById('notation-img');
  const prefs = (state.outputPrefs && state.outputPrefs.stream) || {};
  const showNotation = mode === 'slide' && slide && slide.notation && prefs.showNotation !== false;
  nBand.style.display = showNotation ? 'flex' : 'none';
  if (showNotation && nImg.getAttribute('src') !== slide.notation) nImg.src = slide.notation;

  const showText = !showNotation && mode === 'slide' && slide && slide.lines && slide.lines.length;
  if (showText) {
    const text = slide.lines.join('\n');
    const caption = (state.captions && state.captions.stream) || '';
    const apply = () => {
      thirdText.textContent = text;
      lastThirdText = text;
      thirdMeta.textContent = caption;
      third.classList.add('visible');
    };
    clearTimeout(thirdSwapTimer);
    if (fade && text !== lastThirdText && third.classList.contains('visible')) {
      third.classList.remove('visible');
      thirdSwapTimer = setTimeout(apply, ms);
    } else {
      apply();
    }
  } else {
    clearTimeout(thirdSwapTimer);
    third.classList.remove('visible');
  }
}

window.api.onRender(render);
