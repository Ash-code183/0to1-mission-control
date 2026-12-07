// Model providers for the router: <home>/providers.json (schema in ../README.md).
// A provider is an Anthropic-compatible API (OpenRouter, Mesh-style gateways, a self-hosted proxy).
// Key values live in the secret store (models scope); this file holds the secret NAME only.
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { paths as mcPaths } from '../../../cli/lib/paths.mjs';
import { readJson, writeJson, writeAtomic, ensureDir } from '../../../cli/lib/fsutil.mjs';
import { getSecret } from '../../../cli/lib/secrets.mjs';

export const PROVIDER_ID_RE = /^[a-z][a-z0-9-]*$/;
export const RESERVED_IDS = ['private'];
/** Plain Claude aliases the picker always shows (the user's own Claude account). */
export const CLAUDE_ALIASES = [
  { id: 'default', label: 'Claude (account default)' },
  { id: 'opus', label: 'Claude Opus' },
  { id: 'sonnet', label: 'Claude Sonnet' },
  { id: 'haiku', label: 'Claude Haiku' },
];

export function providersFile(p = mcPaths()) {
  return path.join(p.root, 'providers.json');
}

export function readProviders(p = mcPaths()) {
  const doc = readJson(providersFile(p), { version: 1, providers: {} });
  if (typeof doc.providers !== 'object' || doc.providers === null) doc.providers = {};
  return doc;
}

export function writeProviders(doc, p = mcPaths()) {
  writeJson(providersFile(p), { version: 1, ...doc }, 0o644);
}

/** Returns a list of problems (empty = valid). */
export function validateProvider(id, prov) {
  const errs = [];
  if (!PROVIDER_ID_RE.test(id)) errs.push(`bad provider id "${id}" (use a-z, 0-9, -)`);
  if (RESERVED_IDS.includes(id)) errs.push(`"${id}" is reserved`);
  if (!/^https?:\/\//.test(prov?.base_url || '')) errs.push('base_url must start with http:// or https://');
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(prov?.key || '')) errs.push('key must be a secret name in UPPER_SNAKE_CASE');
  if (prov?.auth && !['token', 'api-key'].includes(prov.auth)) errs.push('auth must be "token" or "api-key"');
  for (const [alias, spec] of Object.entries(prov?.models ?? {})) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(alias)) errs.push(`bad alias "${alias}"`);
    if (!modelId(spec)) errs.push(`alias "${alias}" has no model id`);
  }
  return errs;
}

function modelId(spec) {
  return typeof spec === 'string' ? spec : spec?.model;
}

/** For the model picker: [{id:'<provider>:<alias>', label, provider}] */
export function loadProviders(ctx) {
  const doc = readProviders(ctx?.paths ?? mcPaths());
  const out = [];
  for (const [id, prov] of Object.entries(doc.providers)) {
    if (validateProvider(id, prov).length) continue;
    for (const [alias, spec] of Object.entries(prov.models ?? {})) {
      const label = (typeof spec === 'object' && spec.label) || `${prov.label || id}: ${alias}`;
      out.push({ id: `${id}:${alias}`, label, provider: id });
    }
  }
  return out;
}

export class RouteError extends Error {
  constructor(code, msg) {
    super(msg);
    this.code = code; // 'no-provider' | 'bad-provider' | 'unknown-alias' | 'no-key'
  }
}

/**
 * Resolve '<provider>:<alias>' to the model id and the env for the Claude process.
 * The env holds the key value: hand it to the child process only, never log it.
 */
export function resolveRoute(provider, alias, p = mcPaths()) {
  const prov = readProviders(p).providers[provider];
  if (!prov) throw new RouteError('no-provider', `no provider "${provider}" in ${providersFile(p)}`);
  const errs = validateProvider(provider, prov);
  if (errs.length) throw new RouteError('bad-provider', `provider "${provider}": ${errs.join('; ')}`);
  let spec = prov.models?.[alias];
  // A full model id works without an alias when the provider allows it (ids with a slash always pass).
  if (!spec && (prov.passthrough === true || alias.includes('/'))) spec = alias;
  if (!spec) {
    const known = Object.keys(prov.models ?? {}).join(', ') || '(none)';
    throw new RouteError('unknown-alias', `unknown model "${alias}" for provider "${provider}". Known: ${known}`);
  }
  const model = modelId(spec);
  const key = getSecret(prov.key, p);
  if (!key) throw new RouteError('no-key', `secret ${prov.key} is not set. Run: 0to1 providers add ${provider}`);
  const small = prov.small_fast_model || model;
  const context = (typeof spec === 'object' && spec.context) || prov.context || 0;
  const env = {
    ANTHROPIC_BASE_URL: prov.base_url.replace(/\/+$/, ''),
    [prov.auth === 'api-key' ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN']: key,
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: small, // background helper calls: cheapest model
    ANTHROPIC_SMALL_FAST_MODEL: small,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  // Tell Claude Code the real context window of a non-Claude model (else it compacts too early).
  if (Number(context) > 0) env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(context);
  for (const [k, v] of Object.entries(env)) {
    if (/[\r\n]/.test(v)) throw new RouteError('bad-provider', `${k} contains a line break`);
  }
  return { model, env };
}

// ---------- settings merge (memory module hands us a --settings file) ----------

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Merge two Claude settings objects. `theirs` wins on conflicts, except arrays under `hooks`,
 * which concatenate (ours first), so both sets of hooks run.
 */
export function mergeSettings(ours, theirs, inHooks = false) {
  if (Array.isArray(ours) && Array.isArray(theirs)) return inHooks ? [...ours, ...theirs] : theirs;
  if (!isObj(ours) || !isObj(theirs)) return theirs === undefined ? ours : theirs;
  const out = { ...ours };
  for (const [k, v] of Object.entries(theirs)) {
    out[k] = k in ours ? mergeSettings(ours[k], v, inHooks || k === 'hooks') : v;
  }
  return out;
}

/** `--settings` takes a file path or a JSON string. */
export function readSettingsArg(arg) {
  const t = String(arg).trim();
  if (t.startsWith('{')) return JSON.parse(t);
  return JSON.parse(fs.readFileSync(arg, 'utf8'));
}

/** Merge our settings file with the caller's --settings value. Returns the merged file path. */
export function writeMergedSettings(oursFile, theirsArg, p = mcPaths()) {
  const merged = mergeSettings(readSettingsArg(oursFile), readSettingsArg(theirsArg));
  const body = JSON.stringify(merged, null, 2) + '\n';
  const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 16);
  // Content-addressed name: the same pair always maps to one file, so nothing piles up.
  const file = path.join(ensureDir(path.join(p.run, 'settings'), 0o700), `merged-${hash}.json`);
  if (!fs.existsSync(file)) writeAtomic(file, body, 0o600);
  return file;
}
