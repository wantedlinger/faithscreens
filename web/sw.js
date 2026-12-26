// Answers "media/<name>" from this browser's own storage, with byte ranges so
// videos play. Everything else goes to the website as usual.
const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' };
const base = new URL('media/', self.registration.scope).href;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.url.startsWith(base)) e.respondWith(serve(e.request));
});

function stored(rel) {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('faithscreens-planner', 1);
    r.onerror = () => reject(r.error);
    // The page creates the storage; never create an empty one from here.
    r.onupgradeneeded = () => r.transaction.abort();
    r.onsuccess = () => {
      const get = r.result.transaction('media').objectStore('media').get(rel);
      get.onsuccess = () => { r.result.close(); resolve(get.result); };
      get.onerror = () => { r.result.close(); reject(get.error); };
    };
  });
}

async function serve(request) {
  let blob, rel;
  try { rel = decodeURIComponent(request.url.slice(base.length).replace(/[?#].*$/, '')); blob = await stored(rel); } catch {}
  if (!blob) return new Response(null, { status: 404 });
  const headers = {
    'Content-Type': TYPES[rel.split('.').pop().toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes',
    // An SVG opened on its own must not be able to run scripts.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox"
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  if (!m || (!m[1] && !m[2])) return new Response(blob, { headers: { ...headers, 'Content-Length': String(blob.size) } });
  let start = m[1] ? +m[1] : Math.max(0, blob.size - +m[2]);
  let end = m[1] && m[2] ? Math.min(+m[2], blob.size - 1) : blob.size - 1;
  if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + blob.size } });
  return new Response(blob.slice(start, end + 1), { status: 206,
    headers: { ...headers, 'Content-Range': 'bytes ' + start + '-' + end + '/' + blob.size, 'Content-Length': String(end - start + 1) } });
}
