#!/usr/bin/env node
// Guard for a compiled engine binary: the engine must be built in production mode.
// Upstream picks its log folder with `process.env.NODE_ENV === 'production'`, and the minifier
// inlines that at build time. A development build puts logs under the binary's own virtual path
// and crashes on start with "EACCES: mkdir '/$bunfs'" (the v0.2.0 release bug).
//   node engine/check-build.mjs <binary>   → exit 0 = production build, 1 = not
import fs from 'node:fs';

const file = process.argv[2];
if (!file) { console.error('usage: check-build.mjs <binary>'); process.exit(2); }
const s = fs.readFileSync(file).toString('latin1');

// Ternary still present: the flag it reads must be compiled as true (!0).
const tern = s.match(/function [\w$]+\(\)\{return ([\w$]+)\?[\w$]+\.join\([\w$]+\(\),"logs"\):[\w$]+\.join\([\w$]+,"\.\.","data","logs"\)\}/);
if (tern) {
  const name = tern[1].replace(/\$/g, '\\$');
  const v = s.match(new RegExp(`[,;\\s]${name}=(!0|!1)`));
  if (v?.[1] === '!0') { console.log(`ok: production build (${tern[1]}=!0)`); process.exit(0); }
  console.error(`FAIL: development build (${tern[1]}=${v?.[1] ?? '?'}); the engine would crash on start`);
  process.exit(1);
}
// Ternary folded away by --define: the production form must be there.
if (/function [\w$]+\(\)\{return [\w$]+\.join\([\w$]+\(\),"logs"\)\}/.test(s)) {
  console.log('ok: production build (log path folded)');
  process.exit(0);
}
console.error('FAIL: cannot find the engine log-path code; check this guard against the new upstream');
process.exit(1);
