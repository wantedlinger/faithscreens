// Runs the real app, hidden and on throwaway data: the full screen-by-screen
// suite and the crash/unplug test at the same time.
//   node tools/app-test.js [results folder] [path to a packaged app]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const pdf = require('./test-pdf');

const root = path.join(__dirname, '..');
const out = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'faithscreens-app-test-')));
const packaged = process.argv[3] && path.resolve(process.argv[3]);
if (!packaged && !fs.existsSync(path.join(root, 'node_modules/electron/dist'))) {
  console.error('Electron is not installed yet: npx install-electron');
  process.exit(1);
}
const bin = packaged || require('electron');
fs.mkdirSync(out, { recursive: true });
const testPdf = path.join(out, 'Test slides.pdf');
fs.writeFileSync(testPdf, pdf());

function run(name, test) {
  const dir = path.join(out, name), tmp = path.join(out, 'tmp-' + name);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (/\.(png|json|txt|faithservice)$/.test(f)) fs.unlinkSync(path.join(dir, f));
  const log = fs.openSync(path.join(out, name + '.log'), 'w');
  return new Promise((resolve) => {
    const child = spawn(bin, packaged ? [] : ['.'], {
      cwd: root, stdio: ['ignore', log, log],
      env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp, WT_TEST: test, WT_SCREENSHOT: dir, WT_TEST_PDF: testPdf }
    });
    const timer = setTimeout(() => { console.log(name + ' did not finish in 90 seconds'); child.kill(); }, 90000);
    child.on('error', (e) => { clearTimeout(timer); console.log(name + ' did not start: ' + e.message); resolve(); });
    child.on('exit', () => { clearTimeout(timer); resolve(); });
  });
}

let bad = 0;
const ok = (name, pass, got) => { console.log((pass ? 'ok   ' : 'FAIL ') + name + (pass ? '' : ': ' + JSON.stringify(got))); if (!pass) bad++; };
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')); } catch (e) { return { missing: e.message }; } };

Promise.all([run('suite', ''), run('safety', 'safety')]).then(() => {
  const s = read('safety/safety-test.json');
  ok('safety test ran', !s.missing && !s.error, s.missing || s.error);
  for (const [k, v] of Object.entries(s)) if (typeof v === 'boolean') ok(k, v, v);
  ok('remote works on this computer', s.remoteLocal === 200, s.remoteLocal);
  ok('remote refuses web pages', s.remoteFromWebPage === 403, s.remoteFromWebPage);
  const a = read('suite/autoadvance-test.json');
  ok('service flows forward and back', a.afterIndex === 0 && a.back === a.before && a.directStaysPut === true, a);
  const b = read('suite/songbg-test.json');
  ok('song backgrounds', !!(b.withBg && b.cleared), b);
  const r = read('suite/remote-test.json');
  ok('remote next + timer', !!(r.next && r.next.code === 200 && r.timer.code === 200 && /Verse/.test(r.status.body)), r);
  const d = read('suite/display-rematch-test.json');
  ok('display is found again under a new id', !!d.rematched && d.resolvedId === d.expectedId, d);
  const p = read('suite/slides-refresh-test.json');
  ok('PDF slides import and refresh', p.pagesBefore === 1 && p.pagesAfter === 1 && p.newFolder === true && p.firstPageLoads === true, p);
  const e = path.join(out, 'suite', 'screenshot-error.txt');
  ok('suite had no errors', !fs.existsSync(e), fs.existsSync(e) && fs.readFileSync(e, 'utf8'));
  console.log('Screenshots and results: ' + out);
  process.exit(bad ? 1 : 0);
});
