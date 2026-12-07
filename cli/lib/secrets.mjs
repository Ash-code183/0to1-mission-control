// Secret store: <home>/secrets/{core,models,tools}.env, mode 0600, folder 0700.
//   core   → the dashboard service and every agent (Claude token, Cursor key)
//   models → model shims only (provider keys: Venice, OpenRouter, Mesh …)
//   tools  → only processes started through `0to1 with-tools` (MCP servers, Telegram, media APIs)
// Values are never printed. list() returns names only.
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './paths.mjs';
import { ensureDir, writeAtomic } from './fsutil.mjs';

export const SCOPES = ['core', 'models', 'tools'];
const NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

function file(scope, p) {
  if (!SCOPES.includes(scope)) throw new Error(`unknown secret scope '${scope}' (use ${SCOPES.join('|')})`);
  return path.join(p.secretsDir, `${scope}.env`);
}

/** Parse KEY=value lines. Values may be single- or double-quoted. */
export function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith('#')) continue;
    let v = m[2];
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\\([\\"$`])/g, '$1');
    else if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1).replace(/'\\''/g, "'");
    out[m[1]] = v;
  }
  return out;
}

function quote(v) {
  if (/[\n\r]/.test(v)) throw new Error('secret values cannot contain newlines');
  // Double quotes with \ " $ ` escaped: read back the same by parseEnv, bash `source`, systemd EnvironmentFile=.
  return /^[A-Za-z0-9_./:@+=,-]*$/.test(v) ? v : `"${v.replace(/([\\"$`])/g, '\\$1')}"`;
}

function readScope(scope, p) {
  try {
    return parseEnv(fs.readFileSync(file(scope, p), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

function writeScope(scope, obj, p) {
  ensureDir(p.secretsDir, 0o700);
  fs.chmodSync(p.secretsDir, 0o700);
  const body = Object.entries(obj)
    .map(([k, v]) => `${k}=${quote(v)}`)
    .join('\n');
  writeAtomic(file(scope, p), body ? body + '\n' : '', 0o600);
}

export function setSecret(scope, name, value, p = paths()) {
  if (!NAME_RE.test(name)) throw new Error(`bad secret name '${name}': use UPPER_SNAKE_CASE`);
  if (typeof value !== 'string' || value === '') throw new Error(`empty value for ${name}`);
  // a name lives in exactly one scope
  for (const s of SCOPES) if (s !== scope) {
    const o = readScope(s, p);
    if (name in o) { delete o[name]; writeScope(s, o, p); }
  }
  const o = readScope(scope, p);
  o[name] = value;
  writeScope(scope, o, p);
}

export function removeSecret(name, p = paths()) {
  let removed = false;
  for (const s of SCOPES) {
    const o = readScope(s, p);
    if (name in o) { delete o[name]; writeScope(s, o, p); removed = true; }
  }
  return removed;
}

/** Names only: [{name, scope}] */
export function listSecrets(p = paths()) {
  return SCOPES.flatMap((scope) => Object.keys(readScope(scope, p)).map((name) => ({ name, scope })));
}

export function hasSecret(name, p = paths()) {
  return SCOPES.some((s) => name in readScope(s, p));
}

/** For code that must hand a value to a child process. Never log the result. */
export function getSecret(name, p = paths()) {
  for (const s of SCOPES) {
    const o = readScope(s, p);
    if (name in o) return o[name];
  }
  return undefined;
}

/** Env object for the given scopes (later scopes win). */
export function envFor(scopes, p = paths()) {
  return Object.assign({}, ...scopes.map((s) => readScope(s, p)));
}

/** Paths of scope files (for systemd EnvironmentFile=). */
export function scopeFile(scope, p = paths()) {
  return file(scope, p);
}

/** Mask a value for display: keep the last 4 chars. */
export function mask(v) {
  if (!v) return '';
  return v.length <= 8 ? '****' : `****${v.slice(-4)}`;
}
