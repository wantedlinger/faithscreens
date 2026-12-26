// Quick checks that need no install: every script parses, every bundled JSON
// file loads, and nothing private has been added to the repository.
const { execFileSync } = require('child_process');
const fs = require('fs');
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
let bad = 0;
const fail = (m) => { console.error('FAIL ' + m); bad++; };
for (const f of files) {
  if (!fs.existsSync(f)) continue;
  if (/(^|\/)esv|import-esv|\.pdf$|\.p12$|\.p8$|\.pfx$|\.pem$|\.key$|(^|\/)\.env/i.test(f)) fail('private file in the repository: ' + f);
  if (f.endsWith('.js')) {
    try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); } catch (e) { fail(f + '\n' + e.stderr); }
  }
  if (f.endsWith('.json')) {
    try { JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { fail(f + ': ' + e.message); }
  }
}
for (const id of ['kjv', 'asv', 'bsb']) {
  const b = JSON.parse(fs.readFileSync('data/bibles/' + id + '.json', 'utf8').replace(/^\uFEFF/, ''));
  if (b.length !== 66) fail(id + ' has ' + b.length + ' books');
}
if (bad) process.exit(1);
console.log('Checked ' + files.length + ' files, all good.');
