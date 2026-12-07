// Model lists for the chat composer. `id: ''` means "no --model flag" (the default route decides).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Plain Claude aliases. Always present, even when every optional module is off. */
export const CLAUDE_ALIASES = [
  { id: '', label: 'Auto' },
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
  { id: 'fable', label: 'Fable' },
];

const ID_RE = /^[A-Za-z0-9._:/-]{1,80}$/; // same shape the engine accepts for a chat model id

/** Keep only well-formed `{id, label}` rows; drop duplicates of ids already listed. */
export function cleanModels(rows, seen = new Set()) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r.id !== 'string' || !ID_RE.test(r.id) || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({ id: r.id, label: typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 120) : r.id });
  }
  return out;
}

const importFile = (file) => import(pathToFileURL(file).href);

/**
 * Builds the Claude list: aliases + router providers + private models.
 * Optional modules are loaded from the install folder (MC_APP) at request time. A module that is
 * missing, disabled, or throws is skipped — the picker still gets the plain aliases.
 *
 * @param opts { app, home, logger, importer?(file) → module, exists?(file) }
 */
export function createClaudeCatalog(opts = {}) {
  const app = opts.app ?? process.env.MC_APP;
  const home = opts.home ?? process.env.MC_HOME;
  const logger = opts.logger ?? { warn() {} };
  const importer = opts.importer ?? importFile;
  const exists = opts.exists ?? fs.existsSync;
  let ctx = null;
  const warned = new Set();
  const warnOnce = (key, err) => {
    if (warned.has(key)) return;
    warned.add(key);
    logger.warn({ source: key, err: String(err?.message ?? err) }, 'model-catalog: source skipped');
  };

  async function appCtx() {
    if (ctx) { ctx.reloadConfig?.(); return ctx; }
    const { makeCtx } = await importer(path.join(app, 'cli', 'lib', 'ctx.mjs'));
    ctx = makeCtx(home ? { home } : {});
    return ctx;
  }

  async function enabledIds(c) {
    try {
      const { enabledModules } = await importer(path.join(app, 'cli', 'lib', 'manifest.mjs'));
      return new Set(enabledModules(c.config, app).map((m) => m.id));
    } catch {
      return new Set(c.config?.modules?.enabled ?? []);
    }
  }

  async function fromModule(moduleId, rel, exportName, c, enabled) {
    if (!enabled.has(moduleId)) return [];
    const file = path.join(app, 'modules', moduleId, rel);
    if (!exists(file)) return [];
    try {
      const mod = await importer(file);
      if (typeof mod[exportName] !== 'function') throw new Error(`${rel} has no export ${exportName}`);
      return (await mod[exportName](c)) ?? [];
    } catch (err) {
      warnOnce(moduleId, err);
      return [];
    }
  }

  return async function claudeModels() {
    const seen = new Set();
    const models = cleanModels(CLAUDE_ALIASES.slice(1), seen);
    models.unshift(CLAUDE_ALIASES[0]);
    if (!app) return models;
    let c;
    let enabled;
    try {
      c = await appCtx();
      enabled = await enabledIds(c);
    } catch (err) {
      warnOnce('app', err);
      return models;
    }
    models.push(...cleanModels(await fromModule('router', path.join('lib', 'providers.mjs'), 'loadProviders', c, enabled), seen));
    models.push(...cleanModels(await fromModule('private', path.join('lib', 'models.mjs'), 'privateModels', c, enabled), seen));
    return models;
  };
}

// ── Cursor: live list from the Cursor CLI, cached ──────────────────────────────────────────────

export function parseCursorModels(out) {
  // eslint-disable-next-line no-control-regex
  const clean = String(out).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[​-‍﻿]/g, '');
  const models = [];
  for (const line of clean.split('\n')) {
    const m = /^\s*([A-Za-z0-9][A-Za-z0-9._:-]*)\s+-\s+(.+?)\s*$/.exec(line);
    if (m) models.push({ id: m[1] === 'auto' ? '' : m[1], label: m[2].replace(/\s*\((default|current)\)\s*$/i, '').replace(/\s+/g, ' ') });
  }
  return models;
}

export const CURSOR_FALLBACK = [{ id: '', label: 'Auto (default)' }];
const CURSOR_TTL_MS = 10 * 60 * 1000;

/** @param opts { bin?, run?(bin, args) → Promise<stdout>, now?() } */
export function createCursorCatalog(opts = {}) {
  const bin = opts.bin ?? process.env.MC_CURSOR_BIN ?? 'cursor-agent'; // found on PATH
  const now = opts.now ?? Date.now;
  const run = opts.run ?? ((b, args) => new Promise((resolve, reject) => {
    execFile(b, args, { timeout: 30000, maxBuffer: 1 << 20 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  }));
  let cache = { at: 0, models: null };
  return async function cursorModels() {
    if (cache.models && now() - cache.at < CURSOR_TTL_MS) return cache.models;
    let models = [];
    try { models = parseCursorModels(await run(bin, ['--list-models'])); } catch { /* CLI missing or failed */ }
    if (models.length) cache = { at: now(), models };
    return models.length ? models : (cache.models ?? CURSOR_FALLBACK);
  };
}
