#!/bin/bash
# Runs the real app, hidden and on throwaway data: the full screen-by-screen
# suite and the crash/unplug test at the same time. Results go to $1.
set -u
cd "$(dirname "$0")/.."
OUT="${1:-$(mktemp -d)}"
[ -d node_modules/electron/dist ] || { echo "Electron is not installed yet: npx install-electron"; exit 1; }
BIN="$(node -p "require('electron')")"
run() {
  mkdir -p "$OUT/$1" "$OUT/tmp-$1"
  rm -f "$OUT/$1/"*
  TMPDIR="$OUT/tmp-$1" WT_TEST="$2" WT_SCREENSHOT="$OUT/$1" "$BIN" . > "$OUT/$1.log" 2>&1 &
  local pid=$!
  for _ in $(seq 1 90); do kill -0 $pid 2>/dev/null || return 0; sleep 1; done
  kill $pid; echo "$1 did not finish in 90 seconds"
}
run suite "" &
run safety safety &
wait
node - "$OUT" <<'JS'
const fs = require('fs'), path = require('path'), out = process.argv[2];
let bad = 0;
const ok = (name, pass, got) => { console.log((pass ? 'ok   ' : 'FAIL ') + name + (pass ? '' : ': ' + JSON.stringify(got))); if (!pass) bad++; };
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')); } catch (e) { return { missing: e.message }; } };
const s = read('safety/safety-test.json');
ok('safety test ran', !s.missing && !s.error, s.missing || s.error);
for (const [k, v] of Object.entries(s)) if (typeof v === 'boolean') ok(k, v, v);
ok('remote works on this computer', s.remoteLocal === 200, s.remoteLocal);
ok('remote refuses web pages', s.remoteFromWebPage === 403, s.remoteFromWebPage);
const a = read('suite/autoadvance-test.json');
ok('service flows forward and back', a.afterIndex === 0 && a.back === a.before && a.directStaysPut === true, a);
const b = read('suite/songbg-test.json'); ok('song backgrounds', b.withBg && b.cleared, b);
const r = read('suite/remote-test.json'); ok('remote next + timer', r.next && r.next.code === 200 && r.timer.code === 200 && /Verse/.test(r.status.body), r);
const d = read('suite/display-rematch-test.json'); ok('display is found again under a new id', d.rematched && d.resolvedId === d.expectedId, d);
const e = path.join(out, 'suite', 'screenshot-error.txt'); ok('suite had no errors', !fs.existsSync(e), fs.existsSync(e) && fs.readFileSync(e, 'utf8'));
console.log('Screenshots and results: ' + out);
process.exit(bad ? 1 : 0);
JS
