// `0to1 doctor` hook for the packs module: are the links of the installed packs still there?
import fs from 'node:fs';
import { loadState } from './lib/install.mjs';

export async function doctor(ctx) {
  const packs = loadState(ctx.paths).packs;
  const ids = Object.keys(packs);
  if (!ids.length) return [{ name: 'Skill packs', ok: true, detail: 'none installed (optional). See: 0to1 packs list' }];
  const broken = [];
  for (const id of ids) for (const l of packs[id].links ?? []) if (!fs.existsSync(l.link)) broken.push(id);
  const bad = [...new Set(broken)];
  return [{
    name: 'Skill packs',
    ok: true,
    warn: bad.length > 0,
    detail: bad.length ? `${ids.length} installed; links are missing for: ${bad.join(', ')}` : `${ids.length} installed: ${ids.join(', ')}`,
    fix: bad.length ? `0to1 packs update ${bad[0]}` : undefined,
  }];
}
