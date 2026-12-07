// chat-keeper — engine plugin.
// At boot (and every 5 minutes): for each chat the engine lists as "running" whose tmux session is
// gone, create the session again and resume the same Claude conversation.
// Grants: none. Uses ctx.logger + ctx.effect only and talks to the engine over its own loopback API.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { apiBase, claudeProjectDir, engineRoot, tmuxBin, tmuxEnv, tmuxSocket } from './lib/engine-paths.mjs';

const BOOT_RETRY_MS = 10_000;
const BOOT_MAX_TRIES = 30;
const SWEEP_MS = 5 * 60_000;
const SESSION_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const MODEL_RE = /^[A-Za-z0-9._:/-]{1,80}$/;

export const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Session name the engine gives a chat when the row has none stored. */
export const defaultSessionName = (chatId) => `octomux-chat-${chatId}`; // engine-internal naming

/**
 * The `claude …` command line that brings one chat back.
 *  - transcript for the stored session id exists → resume it
 *  - another transcript exists in the chat folder → fork the newest one under the stored id
 *  - nothing on disk → start an empty conversation with the stored id
 */
export function buildResumeCommand(chat, { transcripts = [], skipPermissions = false, pluginDir = null, claudeBin = process.env.MC_CLAUDE_BIN } = {}) {
  const sessionId = chat.harness_session_id && SESSION_ID_RE.test(chat.harness_session_id) ? chat.harness_session_id : null;
  let resume = '';
  if (sessionId && transcripts.some((t) => t.id === sessionId)) resume = `--resume ${sessionId}`;
  else {
    const newest = [...transcripts].sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
    if (newest && SESSION_ID_RE.test(newest.id)) resume = `--resume ${newest.id} --fork-session${sessionId ? ` --session-id ${sessionId}` : ''}`;
    else if (sessionId) resume = `--session-id ${sessionId}`;
  }
  const flags = [
    chat.agent ? `--agent ${shellQuote(chat.agent)}` : '',
    chat.model && MODEL_RE.test(chat.model) ? `--model ${shellQuote(chat.model)}` : '',
    skipPermissions ? '--dangerously-skip-permissions' : '',
    pluginDir ? `--plugin-dir ${shellQuote(pluginDir)}` : '',
  ].filter(Boolean);
  // Same program the engine runs (pinned by absolute path: chat terminals are login shells).
  const cmd = claudeBin && claudeBin.trim() ? shellQuote(claudeBin.trim()) : 'claude';
  return [cmd, resume, ...flags].filter(Boolean).join(' ');
}

function listTranscripts(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
      .map((f) => ({ id: f.replace(/\.jsonl$/, ''), mtimeMs: fs.statSync(path.join(dir, f)).mtimeMs }));
  } catch {
    return [];
  }
}

function readSkipPermissions(root) {
  try {
    return !!JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')).harnesses?.['claude-code']?.dangerouslySkipPermissions;
  } catch {
    return false;
  }
}

/** Newest `<root>/runtime/<version>/plugin` folder the engine unpacked for Claude, if any. */
function enginePluginDir(root) {
  try {
    const base = path.join(root, 'runtime');
    const vers = fs.readdirSync(base).filter((v) => fs.existsSync(path.join(base, v, 'plugin')))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return vers.length ? path.join(base, vers.at(-1), 'plugin') : null;
  } catch {
    return null;
  }
}

/**
 * @param deps { logger, env?, fetch?, exec?(bin, args, opts) }  — everything injectable for tests.
 */
export function createKeeper(deps) {
  const env = deps.env ?? process.env;
  const logger = deps.logger;
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const exec = deps.exec ?? ((bin, args, opts) => execFileSync(bin, args, opts));
  const root = engineRoot(env);
  const sock = tmuxSocket(env);
  const bin = tmuxBin(env);
  const tmux = (args) => exec(bin, ['-S', sock, ...args], { stdio: 'ignore', env: tmuxEnv(env) });
  const hasSession = (name) => {
    try { tmux(['has-session', '-t', `=${name}`]); return true; } catch { return false; }
  };

  /** One pass. Returns false when the engine API is not reachable yet (caller retries). */
  async function sweep() {
    const base = apiBase(env);
    if (!base) { logger.warn('chat-keeper: engine port is not in the environment, cannot sweep'); return false; }
    let chats;
    try {
      const res = await fetchFn(`${base}/api/chats`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      chats = await res.json();
    } catch (err) {
      logger.warn({ err: String(err) }, 'chat-keeper: API not ready');
      return false;
    }
    if (!Array.isArray(chats)) return true;
    const skipPermissions = readSkipPermissions(root);
    const pluginDir = enginePluginDir(root);
    for (const c of chats) {
      if (c.status !== 'running' || c.harness_id !== 'claude-code' || c.task_id) continue;
      const name = c.tmux_session || defaultSessionName(c.id);
      if (hasSession(name)) continue;
      const dir = path.join(root, 'chats', String(c.id));
      if (!fs.existsSync(dir)) { logger.warn({ chat: c.id }, 'chat-keeper: chat folder missing, skip'); continue; }
      const cmd = buildResumeCommand(c, { transcripts: listTranscripts(claudeProjectDir(dir, env)), skipPermissions, pluginDir });
      try {
        fs.mkdirSync(path.dirname(sock), { recursive: true, mode: 0o700 });
        tmux(['new-session', '-d', '-s', name, '-c', dir]);
        tmux(['send-keys', '-t', `${name}:0`, cmd, 'Enter']);
        logger.info({ chat: c.id, label: c.label, cmd }, 'chat-keeper: reopened chat');
      } catch (err) {
        logger.error({ chat: c.id, err: String(err) }, 'chat-keeper: reopen failed');
      }
    }
    return true;
  }
  return { sweep, root, sock };
}

/** Engine plugin entry. */
export async function apply(ctx) {
  const keeper = createKeeper({ logger: ctx.logger });
  let tries = 0;
  const boot = setInterval(async () => {
    tries += 1;
    if ((await keeper.sweep()) || tries > BOOT_MAX_TRIES) clearInterval(boot);
  }, BOOT_RETRY_MS);
  const periodic = setInterval(() => { keeper.sweep(); }, SWEEP_MS);
  boot.unref?.();
  periodic.unref?.();
  ctx.effect(() => { clearInterval(boot); clearInterval(periodic); });
  ctx.logger.info('chat-keeper: armed');
}
