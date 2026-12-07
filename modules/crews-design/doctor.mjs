// Health checks for the design crew: the tools its scripts need.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PW_VERSION = '1.64.1';

export function findPlaywrightCore(home = os.homedir()) {
  if (process.env.PW_CORE && fs.existsSync(process.env.PW_CORE)) return process.env.PW_CORE;
  const root = path.join(home, '.npm', '_npx');
  if (!fs.existsSync(root)) return null;
  for (const d of fs.readdirSync(root)) {
    const pkg = path.join(root, d, 'node_modules', 'playwright-core', 'package.json');
    try {
      if (JSON.parse(fs.readFileSync(pkg, 'utf8')).version === PW_VERSION) return path.dirname(pkg);
    } catch { /* not this one */ }
  }
  return null;
}

// Needed only for some design steps (handoff zips, screenshots): warn, never fail.
const OPTIONAL = new Set(['zip']);

export function findChromium(home = os.homedir()) {
  for (const c of [path.join(home, '.cache', 'ms-playwright'), path.join(home, 'Library', 'Caches', 'ms-playwright')]) {
    if (!fs.existsSync(c)) continue;
    const hit = fs.readdirSync(c).find((d) => /^chromium-\d+$/.test(d));
    if (hit) return path.join(c, hit);
  }
  return null;
}

export async function doctor(ctx) {
  const out = [];
  for (const bin of ['python3', 'git', 'zip', 'node']) {
    const at = ctx.which(bin);
    out.push({ name: `design: ${bin}`, ok: !!at || OPTIONAL.has(bin), warn: !at && OPTIONAL.has(bin), detail: at || (OPTIONAL.has(bin) ? 'not found (only needed to zip a design handoff)' : 'not found'), fix: `Install ${bin} with your package manager.` });
  }
  const pw = findPlaywrightCore();
  out.push({
    name: `design: playwright-core ${PW_VERSION}`, ok: true, warn: !pw, detail: pw ? 'found' : 'not in the npx cache',
    fix: `npx -y playwright-core@${PW_VERSION} --version`,
  });
  const cr = findChromium();
  out.push({
    name: 'design: Chromium for screenshots', ok: true, warn: !cr, detail: cr ? 'found' : 'no cached Chromium',
    fix: `npx -y playwright@${PW_VERSION} install chromium`,
  });
  const host = ctx.get('laptop.host');
  out.push({
    name: 'design: laptop for signed-in captures', ok: true,
    detail: host ? 'laptop configured (handoff copies and the headed browser use it)' : 'no laptop configured: the headed browser opens on this machine',
  });
  return out;
}
