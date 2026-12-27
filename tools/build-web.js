// Builds the browser planner into dist/web: the operator screens from
// src/control, with web/planner-api.js in place of the desktop's preload.js.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const out = path.join(root, 'dist', 'web');
const from = (...p) => path.join(root, ...p);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'bibles'), { recursive: true });

let html = fs.readFileSync(from('src/control/index.html'), 'utf8');
const swap = (a, b) => { if (html.split(a).length !== 2) throw new Error('index.html changed, update tools/build-web.js: ' + a); html = html.replace(a, () => b); };
// "connect-src 'self'": the page cannot send anything to any other website.
html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, () => '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data: blob:; media-src \'self\' blob:; connect-src \'self\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <meta name="robots" content="noindex">');
swap('<title>FaithScreens</title>', '<title>FaithScreens Planner</title>');
swap('<link rel="stylesheet" href="control.css">', '<link rel="stylesheet" href="control.css">\n  <link rel="stylesheet" href="planner.css">');
swap('<h3>Live Output</h3>', '<h3>Preview</h3>');
swap('<div class="live-controls">', '<div id="planner-note">Planner. Your work stays in this browser. Use Save as file to hand it to the church computer.</div>\n    <div class="live-controls">');
swap('Build the running order, then click items top to bottom during the service.', 'Build the running order, then click an item to preview it.');
swap('+ Slides takes PowerPoint, Keynote, and PDF files, or a pasted Google Slides link. Use Refresh on a deck to pull its latest version.', '+ Slides takes PDF files, so export PowerPoint, Keynote or Google Slides decks as PDF first.');
// The legacy build also runs in browsers a few years old. Renamed to .js
// because some web servers send .mjs files as downloads.
swap('../../node_modules/pdfjs-dist/build/pdf.mjs', 'pdf.js');
swap('../../node_modules/pdfjs-dist/build/pdf.worker.mjs', 'pdf.worker.js');
swap('../shared/parser.js', 'parser.js');
swap('../shared/bible.js', 'bible.js');
swap('  <script src="control.js"></script>', '  <script src="service-format.js"></script>\n  <script src="fflate.js"></script>\n  <script src="planner-api.js"></script>\n  <script src="control.js"></script>');
fs.writeFileSync(path.join(out, 'index.html'), html);

const copy = { 'src/control/control.css': 'control.css', 'src/control/control.js': 'control.js', 'src/shared/parser.js': 'parser.js',
  'src/shared/bible.js': 'bible.js', 'src/shared/service-format.js': 'service-format.js', 'web/planner-api.js': 'planner-api.js', 'web/planner.css': 'planner.css',
  'web/sw.js': 'sw.js', 'node_modules/fflate/umd/index.js': 'fflate.js', 'node_modules/pdfjs-dist/legacy/build/pdf.mjs': 'pdf.js',
  'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs': 'pdf.worker.js', 'LICENSE.md': 'LICENSE.md', 'NOTICE': 'NOTICE.txt' };
for (const [a, b] of Object.entries(copy)) fs.copyFileSync(from(a), path.join(out, b));
// Public-domain translations only, named one by one so no other can slip in.
for (const id of ['asv', 'bsb', 'kjv']) fs.copyFileSync(from('data/bibles', id + '.json'), path.join(out, 'bibles', id + '.json'));
console.log('Built ' + path.relative(root, out));
