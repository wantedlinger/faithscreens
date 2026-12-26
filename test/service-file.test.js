const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const yazl = require('yazl');
const { createStore } = require('../src/main/storage');
const { exportService, importService, inspect, checkManifest } = require('../src/main/service-file');

let n = 0;
const newId = (p) => p + '-new' + (++n);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fs-svc-'));
const song = (id, title, line) => ({ id, title, sections: [{ label: 'Verse 1', lines: [line] }] });

async function church() {
  const store = createStore(tmp());
  const media = store.dir('media');
  fs.writeFileSync(path.join(media, 'my bg.png'), 'background');
  fs.writeFileSync(path.join(media, 'clip.mp4'), 'video-bytes');
  fs.mkdirSync(path.join(media, 'Deck-1'));
  fs.writeFileSync(path.join(media, 'Deck-1', 'page-01.png'), 'page one');
  const a = { ...song('s1', 'Amazing Grace', 'Amazing grace'), background: { type: 'image', value: 'my bg.png', url: 'wtmedia://my%20bg.png' } };
  const service = { id: 'svc-1', name: 'Sunday', items: [
    { id: 'i1', type: 'song', songId: 's1', title: 'Amazing Grace' },
    { id: 'i2', type: 'scripture', ref: 'John 3:16', translation: 'kjv' },
    { id: 'i3', type: 'media', name: 'clip.mp4', url: 'wtmedia://clip.mp4', kind: 'video' },
    { id: 'i4', type: 'slides', name: 'Deck', folder: 'Deck-1', pages: ['wtmedia://Deck-1/page-01.png'], source: { kind: 'file', path: '/Users/someone/Deck.pptx' } },
    { id: 'i5', type: 'text', title: 'Welcome', body: 'Hello' }
  ] };
  store.write('library.json', { songs: [a, song('s2', 'Private song', 'not in the service')] });
  store.write('services.json', { services: [service] });
  const out = path.join(tmp(), 'Sunday.faithservice');
  const r = await exportService({ service, library: store.read('library.json'), mediaDir: media, out, appVersion: '1.1.0' });
  return { store, media, service, out, r };
}
const media = (s, u) => fs.readFileSync(path.join(s.root, 'media', decodeURIComponent(u.slice(10))), 'utf8');

test('a service opens on another computer with its songs and media', async () => {
  const { out, r } = await church();
  assert.deepEqual(r, { songs: 1, files: 3, missing: [] });
  const raw = fs.readFileSync(out).toString('latin1');
  assert.ok(!raw.includes('/Users/someone'));
  assert.equal((await inspect(out)).name, 'Sunday');
  const other = createStore(tmp());
  const res = await importService({ file: out, store: other, newId });
  assert.equal(res.songsAdded, 1);
  const svc = other.read('services.json').services[0];
  const lib = other.read('library.json').songs;
  assert.deepEqual(lib.map(s => s.title), ['Amazing Grace']);
  assert.equal(svc.items[0].songId, lib[0].id);
  assert.equal(media(other, lib[0].background.url), 'background');
  assert.equal(media(other, svc.items[2].url), 'video-bytes');
  assert.equal(media(other, svc.items[3].pages[0]), 'page one');
  assert.deepEqual(fs.readdirSync(path.join(other.root, 'incoming')), []);
});

test('nothing already on the computer is overwritten', async () => {
  const { out } = await church();
  const other = createStore(tmp());
  const m = other.dir('media');
  fs.writeFileSync(path.join(m, 'clip.mp4'), 'a different video');
  fs.mkdirSync(path.join(m, 'Deck-1'));
  fs.writeFileSync(path.join(m, 'Deck-1', 'page-01.png'), 'a different page');
  other.write('library.json', { songs: [song('s1', 'Amazing Grace', 'their own wording')] });
  other.write('services.json', { services: [{ id: 'svc-1', name: 'Theirs', items: [] }] });
  await importService({ file: out, mode: 'both', store: other, newId });
  assert.equal(fs.readFileSync(path.join(m, 'clip.mp4'), 'utf8'), 'a different video');
  assert.equal(fs.readFileSync(path.join(m, 'Deck-1', 'page-01.png'), 'utf8'), 'a different page');
  const { services } = other.read('services.json');
  assert.deepEqual(services.map(s => s.name), ['Theirs', 'Sunday (imported)']);
  assert.notEqual(services[1].id, 'svc-1');
  const lib = other.read('library.json').songs;
  assert.deepEqual(lib.map(s => s.title), ['Amazing Grace', 'Amazing Grace (from Sunday)']);
  assert.equal(lib[0].sections[0].lines[0], 'their own wording');
  assert.equal(media(other, services[1].items[2].url), 'video-bytes');
  assert.equal(media(other, services[1].items[3].pages[0]), 'page one');
});

test('sending the same service back and forth makes no duplicates', async () => {
  const { out, store } = await church();
  const res = await importService({ file: out, mode: 'replace', store, newId });
  assert.equal(res.songsReused, 1);
  assert.equal(store.read('services.json').services.length, 1);
  assert.equal(store.read('library.json').songs.length, 2);
  assert.deepEqual(fs.readdirSync(path.join(store.root, 'media')).sort(), ['Deck-1', 'clip.mp4', 'my bg.png']);
});

function makeZip(files) {
  return new Promise((resolve) => {
    const z = new yazl.ZipFile();
    for (const [k, v] of Object.entries(files)) z.addBuffer(Buffer.from(v), k);
    z.end();
    const out = path.join(tmp(), 'x.faithservice');
    z.outputStream.pipe(fs.createWriteStream(out)).on('close', () => resolve(out));
  });
}
const manifest = (over) => ({ format: 'faithscreens-service', version: 1, service: { id: 'a', name: 'A', items: [] }, songs: [], files: [], ...over });

test('unsafe, damaged and foreign files are refused and leave nothing behind', async () => {
  const hash = 'a'.repeat(64);
  for (const p of ['../evil.png', 'a/../../evil.png', '/evil.png', '.hidden.png', 'a\\b.png', 'C:evil.png', 'run.sh', 'a//b.png']) {
    assert.throws(() => checkManifest(manifest({ files: [{ path: p, size: 1, sha256: hash }] })), /unsafe/, p);
  }
  assert.throws(() => checkManifest(manifest({ version: 2 })), /newer/);
  const s = createStore(tmp());
  const bad = await makeZip({ 'manifest.json': JSON.stringify(manifest({ files: [{ path: 'a.png', size: 3, sha256: hash }] })), 'media/a.png': 'abc' });
  await assert.rejects(importService({ file: bad, store: s, newId }), /damaged/);
  const short = await makeZip({ 'manifest.json': JSON.stringify(manifest({ files: [{ path: 'a.png', size: 9, sha256: hash }] })), 'media/a.png': 'abc' });
  await assert.rejects(importService({ file: short, store: s, newId }), /incomplete/);
  await assert.rejects(inspect(await makeZip({ 'other.txt': 'x' })), /not a FaithScreens/);
  const text = path.join(tmp(), 'x.txt'); fs.writeFileSync(text, 'hello');
  await assert.rejects(inspect(text), /not a FaithScreens/);
  assert.deepEqual(fs.readdirSync(path.join(s.root, 'media')), []);
  assert.deepEqual(fs.readdirSync(path.join(s.root, 'incoming')), []);
  assert.equal(s.read('services.json', null), null);
});

test('missing media is reported, and web addresses in a file are dropped', async () => {
  const { store, service, media: m } = await church();
  fs.rmSync(path.join(m, 'clip.mp4'));
  const out = path.join(tmp(), 'b.faithservice');
  const r = await exportService({ service, library: store.read('library.json'), mediaDir: m, out });
  assert.deepEqual(r.missing, ['clip.mp4']);
  const web = await makeZip({ 'manifest.json': JSON.stringify(manifest({ service: { id: 'a', name: 'A', items: [{ id: '1', type: 'media', name: 'x', url: 'https://example.com/x.png' }] } })) });
  const s = createStore(tmp());
  await importService({ file: web, store: s, newId });
  assert.equal(s.read('services.json').services[0].items[0].url, '');
});
