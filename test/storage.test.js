const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { createStore } = require('../src/main/storage');

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-store-'));
  const clock = { t: new Date(2026, 11, 1, 9, 0, 0).getTime() };
  const events = [];
  const store = createStore(root, { now: () => clock.t, onRecovered: (e) => events.push(e), onError: () => {} });
  return { root, clock, events, store, file: (n) => path.join(root, 'library', n) };
}
const svc = (...n) => ({ services: n.map(id => ({ id, name: id, items: [] })) });
const names = (d) => d.services.map(s => s.id);
const HOUR = 3600000;

test('a mistake followed by more saves can still be undone', () => {
  const { store, clock } = setup();
  store.write('services.json', svc('a', 'b', 'c'));
  clock.t += HOUR;
  store.write('services.json', svc());
  store.write('services.json', svc());
  store.write('services.json', svc());
  const good = store.list().find(b => b.services === 3);
  assert.ok(good);
  store.restore(good.id);
  assert.deepEqual(names(store.read('services.json')), ['a', 'b', 'c']);
});

test('a restore can itself be undone', () => {
  const { store, clock } = setup();
  store.write('services.json', svc('old'));
  const id = store.backup('manual');
  clock.t += HOUR;
  store.write('services.json', svc('new'));
  const { undo } = store.restore(id);
  assert.deepEqual(names(store.read('services.json')), ['old']);
  store.restore(undo);
  assert.deepEqual(names(store.read('services.json')), ['new']);
});

test('both live copies damaged: recovers from a dated backup and says so', () => {
  const { store, file, events, root } = setup();
  store.write('services.json', svc('a'));
  store.backup('manual');
  fs.writeFileSync(file('services.json'), '{bad');
  fs.writeFileSync(file('services.json') + '.bak', '{bad');
  assert.deepEqual(names(store.read('services.json', svc())), ['a']);
  assert.equal(events.length, 1);
  assert.equal(fs.readdirSync(path.join(root, 'damaged')).length, 1);
});

test('nothing recoverable: reports it and keeps the damaged file', () => {
  const { store, file, events, root } = setup();
  store.dir('library');
  fs.writeFileSync(file('library.json'), '{bad');
  assert.deepEqual(store.read('library.json', { songs: [] }), { songs: [] });
  assert.equal(events[0].from, null);
  assert.equal(fs.readdirSync(path.join(root, 'damaged')).length, 1);
});

test('first launch is not reported as a recovery', () => {
  const { store, events } = setup();
  store.read('library.json', { songs: [] });
  assert.equal(events.length, 0);
});

test('incomplete data is refused and the good file is left alone', () => {
  const { store } = setup();
  store.write('services.json', svc('a'));
  assert.throws(() => store.write('services.json', {}));
  assert.throws(() => store.write('services.json', null));
  assert.deepEqual(names(store.read('services.json')), ['a']);
});

test('identical backups are skipped; old ones thin to one a day, then expire', () => {
  const { store, clock } = setup();
  store.write('services.json', svc('start'));
  assert.ok(store.backup('manual'));
  assert.equal(store.backup('manual'), null);
  for (let h = 0; h < 40 * 24; h += 6) {
    clock.t += 6 * HOUR;
    store.write('services.json', svc('h' + h));
    store.backup('auto');
  }
  store.prune();
  const list = store.list();
  const days = new Set(list.map(b => b.id.slice(0, 10)));
  assert.ok(days.size >= 29 && days.size <= 31, 'days kept: ' + days.size);
  assert.ok(list.length < 45, 'kept: ' + list.length);
});

test('a restore keeps this computer\'s displays, remote key and ESV key', () => {
  const { store, clock } = setup();
  store.write('services.json', svc('a'));
  store.write('settings.json', { theme: { fontSize: 50 }, displays: { main: '1' }, esvApiKey: 'old' });
  const id = store.backup('manual');
  clock.t += HOUR;
  store.write('settings.json', { theme: { fontSize: 90 }, displays: { main: '2' }, remote: { key: 'k' } });
  store.restore(id);
  const s = store.read('settings.json');
  assert.equal(s.theme.fontSize, 50);
  assert.equal(s.displays.main, '2');
  assert.equal(s.remote.key, 'k');
  assert.equal(s.esvApiKey, undefined);
});

test('second location: copies media, leaves out keys, restores on a new computer', async () => {
  const { store } = setup();
  const usb = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-usb-'));
  store.write('services.json', svc('a'));
  store.write('library.json', { songs: [{ id: 's', title: 'T' }] });
  store.write('settings.json', { esvApiKey: 'SECRET', remote: { key: 'SECRET' }, theme: {} });
  fs.mkdirSync(path.join(store.dir('media'), 'deck'), { recursive: true });
  fs.writeFileSync(path.join(store.dir('media'), 'deck', 'page-01.png'), 'img');
  store.backup('manual');
  const r = await store.mirror(usb, 'Church Mac');
  assert.equal(r.files, 1);
  assert.equal((await store.mirror(usb, 'Church Mac')).files, 0);
  const all = fs.readdirSync(usb, { recursive: true }).filter(f => f.endsWith('.json'));
  for (const f of all) assert.ok(!fs.readFileSync(path.join(usb, f), 'utf8').includes('SECRET'), f);
  const other = setup().store;
  const b = other.list(path.join(r.folder, 'backups'))[0];
  other.restore(b.id, { backupsDir: path.join(r.folder, 'backups'), mediaDir: path.join(r.folder, 'media') });
  assert.deepEqual(names(other.read('services.json')), ['a']);
  assert.ok(fs.existsSync(path.join(other.root, 'media', 'deck', 'page-01.png')));
  await assert.rejects(store.mirror(path.join(usb, 'missing'), 'x'));
});

test('media: same name never overwrites, delete is recoverable, paths stay inside', () => {
  const { store, root } = setup();
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-src-'));
  fs.writeFileSync(path.join(src, 'bg.png'), 'one');
  assert.equal(store.importMedia(path.join(src, 'bg.png')), 'bg.png');
  fs.writeFileSync(path.join(src, 'bg.png'), 'two');
  assert.equal(store.importMedia(path.join(src, 'bg.png')), 'bg (2).png');
  assert.equal(fs.readFileSync(path.join(root, 'media', 'bg.png'), 'utf8'), 'one');
  const binned = store.binMedia('bg.png');
  assert.equal(fs.readFileSync(binned, 'utf8'), 'one');
  store.write('services.json', svc('a'));
  assert.equal(store.binMedia('../library/services.json'), null);
  assert.equal(store.binMedia(''), null);
});
