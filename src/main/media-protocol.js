// Serves wtmedia://<file> and wtmedia://<folder>/<file> from the media folder,
// with byte ranges so long videos start and seek straight away.
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');

const TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm'
};

async function serveMedia(request, base) {
  let file;
  try {
    const name = decodeURIComponent(request.url.replace(/^wtmedia:\/\//, '').replace(/[?#].*$/, '')).replace(/^\/+/, '');
    file = path.resolve(base, name);
  } catch { return new Response(null, { status: 400 }); }
  if (!file.startsWith(path.resolve(base) + path.sep)) return new Response(null, { status: 404 });
  const stat = await fs.promises.stat(file).catch(() => null);
  if (!stat || !stat.isFile()) return new Response(null, { status: 404 });

  const headers = { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes' };
  let start = 0, end = stat.size - 1, status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  if (m && (m[1] || m[2]) && stat.size) {
    if (m[1]) { start = +m[1]; if (m[2]) end = Math.min(+m[2], end); }
    else start = Math.max(0, stat.size - +m[2]);
    if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + stat.size } });
    status = 206;
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + stat.size;
  }
  headers['Content-Length'] = String(stat.size ? end - start + 1 : 0);
  if (!stat.size) return new Response(null, { status, headers });
  return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status, headers });
}

module.exports = { serveMedia };
