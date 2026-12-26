// Who may use the remote control API.
// - This computer: allowed, unless the request comes from a web page (any site
//   open in a browser here could otherwise change what is on screen).
// - Other devices: only with the key shown in Settings.
const crypto = require('crypto');

function newKey() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes
  return Array.from({ length: 10 }, () => chars[crypto.randomInt(chars.length)]).join('');
}

function sameKey(a, b) {
  const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return !!a && !!b && crypto.timingSafeEqual(h(a), h(b));
}

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function authorize({ address, headers, key, expected }) {
  if (sameKey(key, expected)) return true;
  if (!isLoopback(address)) return false;
  const host = String(headers.host || '').replace(/:\d+$/, '').toLowerCase();
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) return false;
  if (headers.origin) return false;
  const site = headers['sec-fetch-site'];
  return !site || site === 'none' || site === 'same-origin';
}

module.exports = { newKey, authorize };
