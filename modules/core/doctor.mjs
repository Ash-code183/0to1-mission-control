// Core module checks: every core plugin folder is in place.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export async function doctor() {
  const manifest = JSON.parse(fs.readFileSync(path.join(HERE, 'module.json'), 'utf8'));
  return (manifest.plugins ?? []).map((pl) => {
    const entry = path.join(HERE, pl.path, 'index.mjs');
    const ok = fs.existsSync(entry);
    return {
      name: `plugin ${pl.id}`,
      ok,
      detail: ok ? 'in place' : `missing: ${entry}`,
      fix: ok ? undefined : '0to1 update',
    };
  });
}
