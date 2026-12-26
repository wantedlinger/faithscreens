// Bible reference parsing and lookup. Loaded as a plain <script> in the
// control window; exposes window.Bible. Bible data format (thiagobodruk):
// [{ abbrev, name, chapters: [ [verse, verse, ...], ... ] }, ...] in standard
// 66-book Protestant order.

(function () {
  // Canonical names + aliases, by index in the standard book order.
  const BOOKS = [
    ['Genesis', 'gen', 'gn', 'ge'],
    ['Exodus', 'exo', 'ex', 'exod'],
    ['Leviticus', 'lev', 'lv'],
    ['Numbers', 'num', 'nm', 'nu', 'numb'],
    ['Deuteronomy', 'deut', 'dt', 'deu'],
    ['Joshua', 'josh', 'jos', 'js'],
    ['Judges', 'judg', 'jdg', 'jg'],
    ['Ruth', 'rut', 'ru', 'rt'],
    ['1 Samuel', '1sam', '1sa', '1sm', 'i samuel'],
    ['2 Samuel', '2sam', '2sa', '2sm', 'ii samuel'],
    ['1 Kings', '1kgs', '1ki', '1kg', 'i kings'],
    ['2 Kings', '2kgs', '2ki', '2kg', 'ii kings'],
    ['1 Chronicles', '1chr', '1ch', 'i chronicles'],
    ['2 Chronicles', '2chr', '2ch', 'ii chronicles'],
    ['Ezra', 'ezr'],
    ['Nehemiah', 'neh', 'ne'],
    ['Esther', 'est', 'esth', 'et'],
    ['Job', 'jb'],
    ['Psalms', 'psalm', 'psa', 'ps', 'pss', 'psm'],
    ['Proverbs', 'prov', 'pro', 'prv', 'pr'],
    ['Ecclesiastes', 'eccl', 'ecc', 'ec', 'qoheleth'],
    ['Song of Solomon', 'song', 'sos', 'so', 'song of songs', 'canticles'],
    ['Isaiah', 'isa', 'is'],
    ['Jeremiah', 'jer', 'jr', 'je'],
    ['Lamentations', 'lam', 'lm', 'la'],
    ['Ezekiel', 'ezek', 'eze', 'ezk', 'ez'],
    ['Daniel', 'dan', 'dn', 'da'],
    ['Hosea', 'hos', 'ho'],
    ['Joel', 'jl', 'joe'],
    ['Amos', 'am', 'amo'],
    ['Obadiah', 'obad', 'oba', 'ob'],
    ['Jonah', 'jon', 'jnh'],
    ['Micah', 'mic', 'mi'],
    ['Nahum', 'nah', 'na'],
    ['Habakkuk', 'hab', 'hk', 'hab'],
    ['Zephaniah', 'zeph', 'zep', 'zp'],
    ['Haggai', 'hag', 'hg'],
    ['Zechariah', 'zech', 'zec', 'zc'],
    ['Malachi', 'mal', 'ml'],
    ['Matthew', 'matt', 'mat', 'mt'],
    ['Mark', 'mrk', 'mk', 'mar'],
    ['Luke', 'luk', 'lk', 'lu'],
    ['John', 'joh', 'jhn', 'jn', 'jo'],
    ['Acts', 'act', 'ac'],
    ['Romans', 'rom', 'rm', 'ro'],
    ['1 Corinthians', '1cor', '1co', 'i corinthians'],
    ['2 Corinthians', '2cor', '2co', 'ii corinthians'],
    ['Galatians', 'gal', 'gl', 'ga'],
    ['Ephesians', 'eph', 'ep'],
    ['Philippians', 'phil', 'php', 'ph', 'phili'],
    ['Colossians', 'col', 'cl', 'co'],
    ['1 Thessalonians', '1thess', '1th', '1ts', 'i thessalonians'],
    ['2 Thessalonians', '2thess', '2th', '2ts', 'ii thessalonians'],
    ['1 Timothy', '1tim', '1ti', '1tm', 'i timothy'],
    ['2 Timothy', '2tim', '2ti', '2tm', 'ii timothy'],
    ['Titus', 'tit', 'tt', 'ti'],
    ['Philemon', 'phlm', 'phm', 'philem'],
    ['Hebrews', 'heb', 'hb', 'he'],
    ['James', 'jas', 'jm', 'ja'],
    ['1 Peter', '1pet', '1pe', '1pt', 'i peter'],
    ['2 Peter', '2pet', '2pe', '2pt', 'ii peter'],
    ['1 John', '1joh', '1jn', '1jo', 'i john'],
    ['2 John', '2joh', '2jn', '2jo', 'ii john'],
    ['3 John', '3joh', '3jn', '3jo', 'iii john'],
    ['Jude', 'jud', 'jd'],
    ['Revelation', 'rev', 're', 'rv', 'apocalypse']
  ];

  function norm(s) {
    return s.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
  }

  function findBook(name) {
    const n = norm(name);
    if (!n) return -1;
    const flat = n.replace(/\s+/g, '');
    // Exact match on canonical name or alias (spaces ignored, so "1 jn" = "1jn")
    for (let i = 0; i < BOOKS.length; i++) {
      if (BOOKS[i].some(a => norm(a).replace(/\s+/g, '') === flat)) return i;
    }
    // Prefix match on canonical name (e.g. "phili" -> Philippians)
    const candidates = [];
    for (let i = 0; i < BOOKS.length; i++) {
      if (norm(BOOKS[i][0]).startsWith(n)) candidates.push(i);
    }
    return candidates.length === 1 ? candidates[0] : -1;
  }

  // Parse "John 3:16-18", "1 Cor 13", "ps 23:1" ->
  // { bookIndex, bookName, chapter, verseStart, verseEnd } or { error }
  function parseRef(input) {
    const m = String(input).trim().match(/^(\d?\s*[a-z. ]+?)\s*(\d+)(?:\s*[:.]\s*(\d+)(?:\s*[-–]\s*(\d+))?)?$/i);
    if (!m) return { error: 'Could not read that reference. Try something like "John 3:16-18" or "Psalm 23".' };
    const bookIndex = findBook(m[1]);
    if (bookIndex < 0) return { error: 'Unknown book: "' + m[1].trim() + '"' };
    return {
      bookIndex,
      bookName: BOOKS[bookIndex][0],
      chapter: parseInt(m[2], 10),
      verseStart: m[3] ? parseInt(m[3], 10) : null,
      verseEnd: m[4] ? parseInt(m[4], 10) : (m[3] ? parseInt(m[3], 10) : null)
    };
  }

  // Returns { reference, verses: [{ num, text }] } or { error }
  function getVerses(bibleData, ref) {
    const book = bibleData[ref.bookIndex];
    if (!book) return { error: 'Book not found in this translation.' };
    const chapter = book.chapters[ref.chapter - 1];
    if (!chapter) return { error: ref.bookName + ' only has ' + book.chapters.length + ' chapters.' };
    let start = ref.verseStart || 1;
    let end = ref.verseEnd || chapter.length;
    if (start > chapter.length) return { error: ref.bookName + ' ' + ref.chapter + ' only has ' + chapter.length + ' verses.' };
    end = Math.min(end, chapter.length);
    const verses = [];
    for (let v = start; v <= end; v++) {
      // This dataset uses {word} for supplied (italicized) words - keep the
      // word - and {phrase: Heb. ...} for marginal notes - drop those.
      const text = chapter[v - 1]
        .replace(/\{[^{}]*:[^{}]*\}/g, '')
        .replace(/\{([^{}]*)\}/g, '$1')
        .replace(/\s{2,}/g, ' ')
        .replace(/\s+([,.;:!?])/g, '$1')
        .trim();
      // Verses a translation omits (e.g. ESV Matthew 17:21) are empty slots.
      if (text) verses.push({ num: v, text });
    }
    const refLabel = ref.bookName + ' ' + ref.chapter +
      (ref.verseStart ? ':' + start + (end !== start ? '-' + end : '') : '');
    return { reference: refLabel, verses };
  }

  window.Bible = { parseRef, getVerses, BOOKS };
})();
