const test = require('node:test');
const assert = require('node:assert');
const { planDisplayChange } = require('../src/main/displays');
const { authorize, newKey } = require('../src/main/remote-auth');

test('projector unplugged: only its output closes; it returns when plugged in', () => {
  const placed = { main: 2, stage: 3, stream: null };
  let r = planDisplayChange({ displayIds: [1, 3], placed, waiting: new Set(), target: () => null });
  assert.deepEqual(r, { close: ['main'], open: [] });
  const waiting = new Set(['main']);
  r = planDisplayChange({ displayIds: [1, 3], placed: { ...placed, main: null }, waiting, target: () => null });
  assert.deepEqual(r, { close: [], open: [] });
  r = planDisplayChange({ displayIds: [1, 3, 9], placed: { ...placed, main: null }, waiting, target: () => 9 });
  assert.deepEqual(r, { close: [], open: ['main'] });
});

test('plugging in a screen never opens an output that was not showing', () => {
  const r = planDisplayChange({ displayIds: [1, 2], placed: { main: null, stage: null, stream: null }, waiting: new Set(), target: () => 2 });
  assert.deepEqual(r, { close: [], open: [] });
});

test('remote access rules', () => {
  const expected = newKey();
  const local = (headers, key) => authorize({ address: '127.0.0.1', headers: { host: 'localhost:7777', ...headers }, key, expected });
  const lan = (key) => authorize({ address: '192.168.1.20', headers: { host: '192.168.1.5:7777' }, key, expected });
  assert.equal(local({}), true);
  assert.equal(local({ 'sec-fetch-site': 'none' }), true);
  assert.equal(local({ 'sec-fetch-site': 'cross-site' }), false);
  assert.equal(local({ origin: 'https://example.com' }), false);
  assert.equal(local({ host: 'evil.example:7777' }), false);
  assert.equal(lan(), false);
  assert.equal(lan('wrong'), false);
  assert.equal(lan(expected), true);
  assert.equal(authorize({ address: '192.168.1.20', headers: {}, key: '', expected: '' }), false);
});
