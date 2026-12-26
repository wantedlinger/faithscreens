// Song file parser: turns plain text, ChordPro, and OpenLyrics XML files
// into { title, author, copyright, sections: [{ label, lines: [] }] }.

const SECTION_WORDS = '(verse|chorus|bridge|pre[- ]?chorus|intro|outro|ending|tag|refrain|interlude|vamp|coda)';
// A line that is ONLY a section label, e.g. "Verse 1", "[Chorus]", "(Bridge)", "V1", "C:"
const LABEL_RE = new RegExp('^\\s*[\\[(]?\\s*' + SECTION_WORDS + '\\s*(\\d+[a-z]?)?\\s*[\\])]?\\s*:?\\s*$', 'i');
const SHORT_LABEL_RE = /^\s*[\[(]?\s*(v|c|b|p|t)(\d+)?\s*[\])]?\s*:?\s*$/i;

function normalizeLabel(raw) {
  const m = raw.match(LABEL_RE);
  if (m) {
    const word = m[1].toLowerCase().replace(/[- ]/g, '');
    const num = m[2] || '';
    const names = {
      verse: 'Verse', chorus: 'Chorus', bridge: 'Bridge', prechorus: 'Pre-Chorus',
      intro: 'Intro', outro: 'Outro', ending: 'Ending', tag: 'Tag',
      refrain: 'Chorus', interlude: 'Interlude', vamp: 'Vamp', coda: 'Coda'
    };
    return (names[word] || word) + (num ? ' ' + num : '');
  }
  const s = raw.match(SHORT_LABEL_RE);
  if (s) {
    const map = { v: 'Verse', c: 'Chorus', b: 'Bridge', p: 'Pre-Chorus', t: 'Tag' };
    return map[s[1].toLowerCase()] + (s[2] ? ' ' + s[2] : '');
  }
  return null;
}

function isLabelLine(line) {
  return LABEL_RE.test(line) || SHORT_LABEL_RE.test(line);
}

function titleFromFilename(filename) {
  return filename
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, c => c.toUpperCase());
}

// ---------- Plain text ----------

function parsePlainText(text, filename) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const song = { title: '', author: '', copyright: '', sections: [] };
  let current = null;
  let verseCount = 0;
  let sawFirstContent = false;

  const push = (label) => {
    current = { label, lines: [] };
    song.sections.push(current);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      current = null; // blank line ends the stanza
      continue;
    }
    if (isLabelLine(line)) {
      push(normalizeLabel(line));
      sawFirstContent = true;
      continue;
    }
    // First non-empty line with no label anywhere in the file yet: treat as title
    // if it is followed by a blank line or looks like a heading.
    if (!sawFirstContent && !song.title && song.sections.length === 0) {
      const next = (lines[i + 1] || '').trim();
      if (next === '') {
        song.title = line.replace(/^#+\s*/, '');
        sawFirstContent = true;
        continue;
      }
      sawFirstContent = true;
    }
    if (!current) {
      verseCount++;
      push('Verse ' + verseCount);
    }
    current.lines.push(line);
  }

  song.sections = song.sections.filter(s => s.lines.length > 0);
  if (!song.title) song.title = titleFromFilename(filename);
  return song;
}

// ---------- ChordPro ----------

function parseChordPro(text, filename) {
  const song = { title: '', author: '', copyright: '', sections: [] };
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let current = null;
  let verseCount = 0;

  const push = (label) => {
    current = { label, lines: [] };
    song.sections.push(current);
  };

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) { current = null; continue; }
    if (line.startsWith('#')) continue; // comment

    const dir = line.match(/^\{([^:}]+):?\s*([^}]*)\}$/);
    if (dir) {
      const key = dir[1].trim().toLowerCase();
      const val = dir[2].trim();
      if (key === 'title' || key === 't') song.title = val;
      else if (key === 'subtitle' || key === 'st' || key === 'artist' || key === 'author') song.author = song.author || val;
      else if (key === 'copyright' || key === 'ccli') song.copyright = song.copyright || val;
      else if (key === 'start_of_chorus' || key === 'soc') push('Chorus');
      else if (key === 'start_of_bridge' || key === 'sob') push('Bridge');
      else if (key === 'start_of_verse' || key === 'sov') push('Verse ' + (++verseCount));
      else if (key.startsWith('end_of_') || key === 'eoc' || key === 'eob' || key === 'eov') current = null;
      else if (key === 'comment' || key === 'c') { /* skip performance comments */ }
      continue;
    }

    // Strip chord brackets like [G] [Am7] [C/E]
    line = line.replace(/\[[^\]]*\]/g, '').replace(/\s{2,}/g, ' ').trim();
    if (!line) continue;
    if (isLabelLine(line)) { push(normalizeLabel(line)); continue; }
    if (!current) push('Verse ' + (++verseCount));
    current.lines.push(line);
  }

  song.sections = song.sections.filter(s => s.lines.length > 0);
  if (!song.title) song.title = titleFromFilename(filename);
  return song;
}

// ---------- OpenLyrics XML ----------

function decodeEntities(s) {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&amp;/g, '&');
}

function openLyricsLabel(name) {
  const m = (name || '').match(/^([a-z]+)(\d*)/i);
  if (!m) return 'Verse';
  const map = { v: 'Verse', c: 'Chorus', b: 'Bridge', p: 'Pre-Chorus', e: 'Ending', i: 'Intro', o: 'Outro', t: 'Tag' };
  return (map[m[1].toLowerCase()] || 'Verse') + (m[2] ? ' ' + m[2] : '');
}

function parseOpenLyrics(text, filename) {
  const song = { title: '', author: '', copyright: '', sections: [] };

  const titleMatch = text.match(/<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i);
  if (titleMatch) song.title = decodeEntities(titleMatch[1].trim());
  const authorMatch = text.match(/<author(?:\s[^>]*)?>([\s\S]*?)<\/author>/i);
  if (authorMatch) song.author = decodeEntities(authorMatch[1].trim());
  const crMatch = text.match(/<copyright(?:\s[^>]*)?>([\s\S]*?)<\/copyright>/i);
  if (crMatch) song.copyright = decodeEntities(crMatch[1].trim());

  const verseRe = /<verse[^>]*name="([^"]*)"[^>]*>([\s\S]*?)<\/verse>/gi;
  let m;
  while ((m = verseRe.exec(text)) !== null) {
    const label = openLyricsLabel(m[1]);
    const body = m[2];
    const lines = body
      .replace(/<comment[^>]*>[\s\S]*?<\/comment>/gi, '')
      .replace(/<chord[^>]*\/>/gi, '')
      .replace(/<chord[^>]*>[\s\S]*?<\/chord>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/lines>\s*<lines[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .split('\n')
      .map(l => decodeEntities(l).trim())
      .filter(Boolean);
    if (lines.length) song.sections.push({ label, lines });
  }

  if (!song.title) song.title = titleFromFilename(filename);
  return song;
}

// ---------- Entry point ----------

function parseSongFile(text, filename) {
  const ext = (filename.match(/\.([^.]+)$/) || [, ''])[1].toLowerCase();
  const looksXml = /^\s*<\?xml|<song[\s>]/i.test(text);
  const looksChordPro = /\{(title|t|start_of_chorus|soc|comment)[:}]/i.test(text) || /\[[A-G][#b]?(m|maj|min|sus|dim|aug|\d)*(\/[A-G][#b]?)?\]/.test(text);

  if (ext === 'xml' || looksXml) return parseOpenLyrics(text, filename);
  if (['cho', 'chopro', 'chordpro', 'crd', 'pro'].includes(ext) || looksChordPro) return parseChordPro(text, filename);
  return parsePlainText(text, filename);
}

// Split a section's lines into slides of at most maxLines lines.
function sectionToSlides(section, maxLines) {
  // Imported songs (WorshipTools) carry their original slide breaks. They are
  // used as long as they still match the lyrics; an edit in the song editor
  // rebuilds the sections without them.
  const parts = section.slides;
  if (Array.isArray(parts) && parts.length && parts.every(p => Array.isArray(p) && p.length) &&
      JSON.stringify(parts.flat()) === JSON.stringify(section.lines)) {
    return parts.map((lines, i) => ({
      label: section.label + (parts.length > 1 ? ' (' + (i + 1) + ')' : ''),
      lines
    }));
  }
  const max = Math.max(1, maxLines || 4);
  const slides = [];
  for (let i = 0; i < section.lines.length; i += max) {
    slides.push({
      label: section.label + (section.lines.length > max ? ' (' + (Math.floor(i / max) + 1) + ')' : ''),
      lines: section.lines.slice(i, i + max)
    });
  }
  return slides;
}

// Parse lyrics typed into the in-app editor: same stanza/label rules as plain
// text, but never treats the first line as a title (the editor has its own
// title field).
function parseManualLyrics(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const sections = [];
  let current = null;
  let verseCount = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { current = null; continue; }
    // [Any name] on its own line is a section name kept exactly as written,
    // e.g. [Title] or [Verse 1 #2] on imported songs.
    const custom = line.match(/^\[([^\[\]]+)\]$/);
    if (custom && (!isLabelLine(line) || normalizeLabel(line) !== custom[1].trim())) {
      current = { label: custom[1].trim(), lines: [] };
      sections.push(current);
      continue;
    }
    if (isLabelLine(line)) {
      current = { label: normalizeLabel(line), lines: [] };
      sections.push(current);
      continue;
    }
    if (!current) {
      current = { label: 'Verse ' + (++verseCount), lines: [] };
      sections.push(current);
    }
    current.lines.push(line);
  }
  return sections.filter(s => s.lines.length > 0);
}

// How the song editor writes a section name so it reads back unchanged:
// plain when the editor recognises it as-is, otherwise in [brackets].
function labelLine(label) {
  const l = String(label || '').trim();
  if (isLabelLine(l) && normalizeLabel(l) === l) return l;
  return '[' + l.replace(/[\[\]]/g, '') + ']';
}

const SongParser = { parseSongFile, sectionToSlides, parseManualLyrics, labelLine };
if (typeof module !== 'undefined' && module.exports) module.exports = SongParser;
if (typeof window !== 'undefined') window.SongParser = SongParser;
