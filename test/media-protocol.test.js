const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { serveMedia } = require('../src/main/media-protocol');

test('serves files, ranges and nothing outside the media folder', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-media-'));
  const base = path.join(root, 'media');
  fs.mkdirSync(path.join(base, 'deck one'), { recursive: true });
  fs.writeFileSync(path.join(base, 'deck one', 'a.mp4'), '0123456789');
  fs.writeFileSync(path.join(root, 'secret.json'), 'x');
  const get = (url, range) => serveMedia({ url, headers: new Headers(range ? { range } : {}) }, base);
  const url = 'wtmedia://deck%20one/a.mp4';
  let r = await get(url);
  assert.equal(r.status, 200); assert.equal(await r.text(), '0123456789'); assert.equal(r.headers.get('content-type'), 'video/mp4');
  r = await get(url, 'bytes=2-4');
  assert.equal(r.status, 206); assert.equal(await r.text(), '234'); assert.equal(r.headers.get('content-range'), 'bytes 2-4/10');
  assert.equal(await (await get(url, 'bytes=8-')).text(), '89');
  assert.equal(await (await get(url, 'bytes=-3')).text(), '789');
  assert.equal((await get(url, 'bytes=50-')).status, 416);
  assert.equal((await get('wtmedia://..%2Fsecret.json')).status, 404);
  assert.equal((await get('wtmedia://missing.png')).status, 404);
  assert.equal((await get('wtmedia://%E0%A4%A')).status, 400);
});
