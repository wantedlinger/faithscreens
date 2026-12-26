// Plans a service in a real browser window, opens the result with the desktop
// app's own code, then sends one back. Run with: npm run test:web
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { createStore } = require('../src/main/storage');
const { exportService, importService } = require('../src/main/service-file');
const format = require('../src/shared/service-format');

const web = path.join(__dirname, '..', 'dist', 'web');
const out = path.resolve(process.env.WEB_TEST_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'faithscreens-web-')));
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'faithscreens-web-data-')));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
let n = 0, bad = 0;
const newId = (p) => p + '-t' + (++n);
const ok = (name, pass, got) => { console.log((pass ? 'ok   ' : 'FAIL ') + name + (pass ? '' : ': ' + JSON.stringify(got))); if (!pass) bad++; };
const timer = setTimeout(() => { console.log('FAIL did not finish in 60 seconds'); app.exit(1); }, 60000);

// A one-page PDF made by hand, so no binary file sits in the repository.
function pdf() {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 320 180]/Contents 4 0 R>>', '<</Length 27>>stream\n1 0 0 rg 0 0 320 180 re f  \nendstream'];
  let s = '%PDF-1.4\n'; const at = [];
  objs.forEach((o, i) => { at.push(s.length); s += (i + 1) + ' 0 obj' + o + 'endobj\n'; });
  const x = s.length;
  return s + 'xref\n0 5\n0000000000 65535 f \n' + at.map(a => String(a).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer<</Size 5/Root 1 0 R>>\nstartxref\n' + x + '\n%%EOF';
}

app.whenReady().then(async () => {
  const asked = [];
  const server = http.createServer((req, res) => {
    const file = path.join(web, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
    asked.push(req.url);
    if (!file.startsWith(web) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const errors = [], outside = [];
  const open = async () => {
    const w = new BrowserWindow({ width: 1280, height: 800, show: false, webPreferences: { contextIsolation: true, sandbox: true } });
    w.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
    w.webContents.session.webRequest.onBeforeRequest((d, cb) => { if (!/^(http:\/\/127\.0\.0\.1|blob:|data:|devtools:)/.test(d.url)) outside.push(d.url); cb({}); });
    await w.loadURL(url);
    return w;
  };
  try {
    let win = await open();
    const js = (code) => win.webContents.executeJavaScript(code, true);
    const until = async (code) => { for (let i = 0; i < 100; i++) { if (await js(code)) return true; await new Promise(r => setTimeout(r, 100)); } return false; };
    const snap = async (name) => fs.writeFileSync(path.join(out, name), (await win.webContents.capturePage()).toPNG());
    ok('planner starts', await until('window.appReady === true'));

    // The church's song list, as the desktop app writes it.
    const songs = format.buildSongsFile({ songs: [
      { id: 's1', title: 'Amazing Grace', sections: [{ label: 'Verse 1', lines: ['Amazing grace how sweet the sound'] }], background: { type: 'image', url: 'wtmedia://x.png' } },
      { id: 's2', title: 'Holy, Holy, Holy', sections: [{ label: 'Verse 1', lines: ['Holy, holy, holy'] }] }] });
    await js(`window.alert = (t) => { window.lastAlert = t; }; window.confirm = () => true; window.saved = [];
      plannerFiles.download = (blob, name) => { saved.push({ blob, name }); };
      window.give = (name, parts) => { plannerFiles.pick = async () => [new File(parts, name)]; };
      window.b64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0)); 0`);
    await js(`give('Our songs.faithsongs', [${JSON.stringify(JSON.stringify(songs))}]); document.getElementById('btn-songs-file').click()`);
    ok('songs file opens', await until('library.songs.length === 2'), await js('window.lastAlert'));

    // Plan a service through the same functions the buttons use.
    await js(`(async () => {
      give('Hall photo.png', [b64('${PNG}')]); await window.api.importMedia();
      const item = (await window.api.listMedia())[0];
      svcNew(); currentService().name = 'Browser Sunday';
      svcAddItem({ type: 'song', songId: 's1', title: 'Amazing Grace' });
      svcAddItem({ type: 'scripture', ref: 'John 3:16', translation: 'kjv' });
      svcAddItem({ type: 'media', name: item.name, url: item.url, kind: 'image' });
      svcAddItem({ type: 'text', title: 'Welcome', body: 'Good morning' });
      give('Notes.pdf', [b64('${Buffer.from(pdf()).toString('base64')}')]);
      const deck = await renderSlidesPdf((await window.api.convertSlides(await window.api.pickSlidesPdf())).pdf);
      svcAddItem({ type: 'slides', name: deck.title, folder: deck.folder, pages: deck.pages });
      await saveServicesDoc(); renderServicePanel(); })()`);
    const loads = (u) => js(`new Promise(r => { const i = new Image(); i.onload = () => r(i.naturalWidth); i.onerror = () => r(0); i.src = ${u}; })`);
    ok('pictures show from browser storage', await loads(`currentService().items[2].url`) === 1);
    ok('PDF decks turn into slides', await loads(`currentService().items[4].pages[0]`) === 1920);
    await js(`openServiceItem(currentService().items[1]).then(() => goLive(0))`);
    ok('Bible passage previews', await until(`/God so loved the world/.test(document.getElementById('pv-text').innerText)`));
    await new Promise(r => setTimeout(r, 400));
    await snap('planner-service.png');
    ok('Sunday controls are hidden', await js(`['btn-black','pw-main','msg-show','timer-start','btn-loop'].every(id => !document.getElementById(id).offsetParent)`));

    // Still there after the page is closed and opened again.
    win.reload();
    await new Promise(r => win.webContents.once('did-finish-load', r));
    ok('work is kept after a reload', await until(`window.appReady === true && currentService() && currentService().items.length === 5`));
    const second = await open();
    await new Promise(r => setTimeout(r, 1200));
    ok('a second tab is stopped', /already open/.test(await second.webContents.executeJavaScript('document.body.innerText')));
    second.destroy();

    // Save as file, then open it on the church computer.
    await js(`window.alert = (t) => { window.lastAlert = t; }; window.confirm = () => false; window.saved = [];
      plannerFiles.download = (blob, name) => { saved.push({ blob, name }); };
      window.b64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
      window.give = (name, parts) => { plannerFiles.pick = async () => [new File(parts, name)]; };
      document.getElementById('svc-save-file').click()`);
    ok('service saves as a file', await until('saved.length === 1'), await js('window.lastAlert'));
    const b64 = await js(`saved[0].blob.arrayBuffer().then(b => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); })`);
    const file = path.join(out, 'from-browser.faithservice');
    fs.writeFileSync(file, Buffer.from(b64, 'base64'));
    const church = createStore(fs.mkdtempSync(path.join(os.tmpdir(), 'fs-church-')));
    church.write('library.json', { songs: [{ id: 's1', title: 'Amazing Grace', sections: songs.songs[0].sections, background: { type: 'color', value: '#123456' } }] });
    const r = await importService({ file, store: church, newId });
    const svc = church.read('services.json').services[0];
    const exists = (u) => fs.existsSync(path.join(church.root, 'media', format.relOf(u)));
    ok('the Mac app opens it', svc.name === 'Browser Sunday' && svc.items.length === 5 && exists(svc.items[2].url) && exists(svc.items[4].pages[0]), svc);
    ok("the church's own song is used, not a copy", r.songsReused === 1 && r.songsAdded === 0 && church.read('library.json').songs[0].background.value === '#123456', r);

    // And back: a service saved by the Mac app opens in the planner.
    svc.name = 'From the church';
    const back = path.join(out, 'from-desktop.faithservice');
    await exportService({ service: svc, library: church.read('library.json'), mediaDir: path.join(church.root, 'media'), out: back, appVersion: 'test' });
    await js(`give('back.faithservice', [b64('${fs.readFileSync(back).toString('base64')}')]); document.getElementById('svc-open-file').click()`);
    ok('the planner opens a file from the Mac app', await until(`servicesDoc.services.length === 2 && currentService().name.startsWith('From the church')`), await js('window.lastAlert'));
    ok('its pictures show', await loads(`currentService().items[2].url`) === 1);

    // A damaged file is refused and changes nothing.
    const broken = fs.readFileSync(file); const at = broken.indexOf('IHDR'); broken[at + 6] ^= 1;
    await js(`window.lastAlert = ''; give('bad.faithservice', [b64('${broken.toString('base64')}')]); document.getElementById('svc-open-file').click()`);
    ok('a damaged file is refused', await until(`/damaged/.test(window.lastAlert)`) && await js('servicesDoc.services.length === 2'), await js('window.lastAlert'));

    win.setSize(420, 800);
    await new Promise(r => setTimeout(r, 400));
    ok('fits a phone', await js('document.documentElement.scrollWidth <= window.innerWidth'), await js('[document.documentElement.scrollWidth, window.innerWidth]'));
    await snap('planner-phone.png');
    ok('nothing is sent to other websites', outside.length === 0, outside);
    ok('only page files are requested, never media or songs', asked.every(u => !/^\/media\//.test(u)), asked);
    ok('no errors in the page', errors.length === 0, errors);
  } catch (err) { ok('test ran', false, String(err.stack || err)); }
  clearTimeout(timer);
  console.log('Screenshots: ' + out);
  app.exit(bad ? 1 : 0);
});
