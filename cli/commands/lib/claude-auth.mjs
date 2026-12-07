// The Claude account step: a login on this machine (laptop) or a long-lived token (server).
import fs from 'node:fs';
import path from 'node:path';
import { log, color } from '../../lib/log.mjs';
import { kindOf } from './home.mjs';
import { claudeDir } from './links.mjs';
import { envSet } from './apply.mjs';

export const CLAUDE_TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN';

/** Is the `claude` CLI logged in? Looks only at whether credentials exist, never at their content. */
export function detectClaudeLogin(ctx) {
  const dir = process.env.CLAUDE_CONFIG_DIR || claudeDir();
  if (fs.existsSync(path.join(dir, '.credentials.json'))) return { loggedIn: true, how: 'login file' };
  if (ctx.platform === 'darwin' && ctx.sh('security', ['find-generic-password', '-s', 'Claude Code-credentials'], { timeout: 10000 }).code === 0) {
    return { loggedIn: true, how: 'keychain' };
  }
  if (ctx.which('claude') && ctx.sh('claude', ['auth', 'status'], { timeout: 20000 }).code === 0) return { loggedIn: true, how: 'claude auth status' };
  return { loggedIn: false };
}

/** True when agents can use a Claude account: a stored token, or a login on this machine. */
export function claudeConnected(ctx) {
  return ctx.secrets.has(CLAUDE_TOKEN) || detectClaudeLogin(ctx).loggedIn;
}

/**
 * Ask for what is missing. → { connected, how: 'token' | 'login' | null }
 * The token comes from a hidden prompt, or from the env variable CLAUDE_CODE_OAUTH_TOKEN.
 */
export async function claudeAuth(ctx, { reconfigure = false } = {}) {
  const has = ctx.secrets.has(CLAUDE_TOKEN);
  if (has && !reconfigure && !envSet(CLAUDE_TOKEN)) { log.ok('A Claude token is stored.'); return { connected: true, how: 'token' }; }
  const kind = kindOf(ctx);
  const login = detectClaudeLogin(ctx);
  if (kind === 'laptop' && login.loggedIn && !envSet(CLAUDE_TOKEN) && !has) {
    log.ok('Claude Code is already logged in on this machine. Agents use that login.');
    if (!ctx.isInteractive() || !(await ctx.confirm('Store a long-lived token too? (needed only if agents must run while you are logged out)', false))) return { connected: true, how: 'login' };
  }
  if (ctx.isInteractive()) {
    if (kind === 'server') console.log('  On a server, use a long-lived token. It works without a browser on this machine.');
    else if (!login.loggedIn) console.log('  Claude Code is not logged in. Log in with "claude" then /login, or store a token here.');
    console.log(`  1. In another terminal, run: ${color.bold('claude setup-token')}`);
    console.log('  2. Follow the link, approve, and copy the token it prints.');
    console.log('  3. Paste the token here. Press Enter to skip.');
  }
  const token = await ctx.ask('Claude token (hidden)', { secret: true, env: CLAUDE_TOKEN, default: has ? ctx.secrets.get(CLAUDE_TOKEN) : '' });
  if (token) {
    if (!/^sk-ant-/.test(token)) log.warn('This does not look like a Claude token (it normally starts with sk-ant-). Stored it anyway.');
    ctx.secrets.set('core', CLAUDE_TOKEN, token.trim());
    log.ok('Stored the Claude token (core secret).');
    return { connected: true, how: 'token' };
  }
  if (login.loggedIn) {
    log.ok('No token stored. Agents use the Claude Code login on this machine.');
    return { connected: true, how: 'login' };
  }
  log.warn('Claude is not connected yet. Agents cannot run until you do one of these:');
  console.log('    claude setup-token   then: 0to1 connect claude');
  console.log('    or log in: start "claude" and type /login');
  return { connected: false, how: null };
}
