#!/usr/bin/env node
// Launcher for the Telegram client. Users set one secret and two config keys; this file maps them to
// the environment the client reads (src/config.ts) and starts it.
//   TELEGRAM_BOT_TOKEN (tools secret)  → MC_TELEGRAM_TOKEN
//   telegram.ownerId / telegram.groupId → MC_TELEGRAM_OWNER_ID / MC_TELEGRAM_GROUP_ID
//   dashboard address, engine folders   → MC_ENGINE_URL, MC_ENGINE_HOME, MC_TMUX_SOCK, …
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeCtx } from '../../cli/lib/ctx.mjs';
import { engineTmuxSocket } from '../../cli/lib/engine.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ENTRY = path.join(HERE, 'dist', 'main.js');
export const GATEWAY_TOKEN = 'OCTOMUX_GATEWAY_TELEGRAM_TOKEN'; // engine-internal: the engine's own Telegram gateway

/**
 * The tmux socket the engine uses: <engine root>/run/tmux.sock, or a short tmpdir path keyed by a hash
 * of the root when that is too long for a Unix socket (same rule as the engine; shared resolver in
 * cli/lib/engine.mjs). An explicit MC_TMUX_SOCK wins.
 */
export function tmuxSocket({ engineHome, env = process.env, tmpdir = os.tmpdir() }) {
  if (env.MC_TMUX_SOCK) return env.MC_TMUX_SOCK;
  return engineTmuxSocket({ engineHome }, tmpdir);
}

/** What is missing or wrong, as sentences a user can act on. Empty = ready. */
export function validate({ token, ownerId, groupId, gatewayToken }) {
  const errs = [];
  if (!token) errs.push('The bot token is missing. Run: 0to1 secret set TELEGRAM_BOT_TOKEN tools');
  if (!/^[1-9]\d{3,}$/.test(String(ownerId ?? ''))) errs.push('telegram.ownerId must be your numeric Telegram user ID. Run: 0to1 config set telegram.ownerId <number>');
  if (!/^-100\d{5,}$/.test(String(groupId ?? ''))) errs.push('telegram.groupId must be the group ID (it starts with -100). Run: 0to1 config set telegram.groupId <number>');
  if (token && gatewayToken && token === gatewayToken) {
    errs.push('The dashboard\'s built-in Telegram gateway uses the same bot token. Telegram allows one reader per bot. Remove that token from the core secrets or use a second bot.');
  }
  return errs;
}

/** Environment for the client process. Pure: every input is an argument. */
export function buildEnv({ token, ownerId, groupId, engineUrl, paths, engineBin, base = process.env, tmpdir, exists }) {
  const env = { ...base };
  env.MC_TELEGRAM_TOKEN = token;
  env.MC_TELEGRAM_OWNER_ID = String(ownerId);
  env.MC_TELEGRAM_GROUP_ID = String(groupId);
  env.MC_HOME = paths.root;
  env.MC_ENGINE_URL = engineUrl;
  env.MC_ENGINE_HOME = paths.engineHome;
  env.MC_ENGINE_BIN = engineBin || path.join(paths.bin, 'mc-engine');
  env.MC_TMUX_SOCK = tmuxSocket({ engineHome: paths.engineHome, env: base, tmpdir });
  env.MC_TELEGRAM_DB = base.MC_TELEGRAM_DB || path.join(paths.state, 'telegram.db');
  env.MC_TELEGRAM_ROUTE_LOG = base.MC_TELEGRAM_ROUTE_LOG || path.join(paths.logs, 'route.log');
  env.MC_TELEGRAM_MODEL_USAGE_LOG = base.MC_TELEGRAM_MODEL_USAGE_LOG || path.join(paths.logs, 'model-usage.log');
  env.MC_ROUTER_BIN = base.MC_ROUTER_BIN || path.join(HERE, 'bin', 'router-status');
  delete env.TELEGRAM_BOT_TOKEN; // the client reads MC_TELEGRAM_TOKEN only; keep one copy in its environment
  return env;
}

export function nodeArgs() {
  // node:sqlite prints an "experimental" warning; the second flag makes hosts with broken IPv6 connect quickly.
  return ['--disable-warning=ExperimentalWarning', '--network-family-autoselection-attempt-timeout=2000', ENTRY];
}

export function collect(ctx, env = process.env) {
  return {
    token: env.TELEGRAM_BOT_TOKEN || ctx.secrets.get('TELEGRAM_BOT_TOKEN') || '',
    ownerId: ctx.get('telegram.ownerId'),
    groupId: ctx.get('telegram.groupId'),
    gatewayToken: env[GATEWAY_TOKEN] || ctx.secrets.get(GATEWAY_TOKEN) || '',
  };
}

async function main() {
  const ctx = makeCtx();
  const c = collect(ctx);
  const errs = validate(c);
  if (!fs.existsSync(ENTRY)) errs.push(`The Telegram client is not built. Run: 0to1 setup   (or: cd ${HERE} && npm ci --include=dev && npm run build)`);
  if (errs.length) {
    for (const e of errs) console.error(`[telegram] ${e}`);
    process.exit(78); // configuration error
  }
  fs.mkdirSync(ctx.paths.state, { recursive: true });
  const env = buildEnv({ ...c, engineUrl: ctx.engine.url(), paths: ctx.paths, engineBin: ctx.engine.binary() });
  const child = spawn(process.execPath, nodeArgs(), { env, cwd: HERE, stdio: 'inherit' });
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => child.kill(sig));
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
