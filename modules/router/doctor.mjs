import fs from 'node:fs';
import path from 'node:path';
import { findReal, SHIMS } from './setup.mjs';
import { readProviders, validateProvider, providersFile } from './lib/providers.mjs';

export async function doctor(ctx) {
  const out = [];
  for (const name of SHIMS) {
    const f = path.join(ctx.paths.bin, name);
    const ok = fs.existsSync(f);
    out.push({ name: `shim ${name}`, ok, detail: ok ? f : 'not installed', fix: '0to1 setup' });
  }
  const real = findReal('claude', ctx);
  out.push({ name: 'claude program', ok: !!real, detail: real || 'not found on PATH', fix: 'Install Claude Code' });
  let doc = { providers: {} };
  try { doc = readProviders(ctx.paths); } catch (err) {
    out.push({ name: 'providers.json', ok: false, detail: err.message, fix: `Fix the JSON in ${providersFile(ctx.paths)}` });
  }
  for (const [id, prov] of Object.entries(doc.providers)) {
    const errs = validateProvider(id, prov);
    if (errs.length) { out.push({ name: `provider ${id}`, ok: false, detail: errs.join('; '), fix: `0to1 providers add ${id}` }); continue; }
    const has = ctx.secrets.has(prov.key);
    out.push({ name: `provider ${id}`, ok: has, detail: has ? `${Object.keys(prov.models ?? {}).length} model(s)` : `secret ${prov.key} is not set`, fix: `0to1 providers add ${id}` });
  }
  return out;
}
