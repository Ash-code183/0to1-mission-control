// Module manifests: modules/<id>/module.json. See docs/CONTRACTS.md for the schema.
import fs from 'node:fs';
import path from 'node:path';
import { APP_DIR } from './paths.mjs';

const REQUIRED = ['id', 'title', 'description'];

export function modulesDir(app = APP_DIR) {
  return path.join(app, 'modules');
}

export function validateManifest(m, where = '') {
  const errs = [];
  for (const k of REQUIRED) if (!m[k]) errs.push(`missing "${k}"`);
  if (m.id && !/^[a-z][a-z0-9-]*$/.test(m.id)) errs.push(`bad id "${m.id}"`);
  for (const s of m.requires?.secrets ?? []) {
    if (!/^[A-Z][A-Z0-9_]+$/.test(s.name || '')) errs.push(`bad secret name "${s.name}"`);
    if (!['core', 'models', 'tools'].includes(s.scope)) errs.push(`secret ${s.name}: bad scope "${s.scope}"`);
  }
  if (errs.length) throw new Error(`invalid module manifest ${where}: ${errs.join('; ')}`);
  return m;
}

/** All modules, sorted: default-on first, then by id. Each gets .dir (absolute). */
export function loadModules(app = APP_DIR) {
  const dir = modulesDir(app);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const f = path.join(dir, name, 'module.json');
    if (!fs.existsSync(f)) continue;
    const m = validateManifest(JSON.parse(fs.readFileSync(f, 'utf8')), f);
    m.dir = path.join(dir, name);
    out.push(m);
  }
  return out.sort((a, b) => Number(!!b.default) - Number(!!a.default) || (a.order ?? 50) - (b.order ?? 50) || a.id.localeCompare(b.id));
}

export function enabledModules(cfg, app = APP_DIR) {
  const on = new Set(cfg.modules?.enabled ?? []);
  return loadModules(app).filter((m) => m.required || on.has(m.id));
}

/** Every secret any enabled module declares: [{name, scope, required, help, url, module}] (deduped by name). */
export function declaredSecrets(mods) {
  const seen = new Map();
  for (const m of mods) for (const s of m.requires?.secrets ?? []) {
    const prev = seen.get(s.name);
    seen.set(s.name, { ...s, required: !!(prev?.required || s.required), module: prev ? `${prev.module},${m.id}` : m.id });
  }
  return [...seen.values()];
}

export async function importModuleFile(m, rel) {
  const { pathToFileURL } = await import('node:url');
  return import(pathToFileURL(path.join(m.dir, rel)).href);
}
