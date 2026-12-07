#!/usr/bin/env node
// SessionStart hook: adds the "Recent chats" roster (and, for task workers, the shared memory index)
// to a new Claude session. Rules: fast, read-only, and it never fails the session. On any error it
// prints nothing and exits 0.
//   node session-start.mjs --kind chat|task [--home <dir>] [--event subagent]
// --event subagent: the same context for a SubagentStart hook (subagents never load auto memory).
// Claude Code sends the hook input as JSON on stdin (we use `cwd`).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

try {
  const argv = process.argv.slice(2);
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const kind = arg('--kind') === 'task' ? 'task' : 'chat';
  let home = arg('--home') || process.env.MC_HOME || '~/.0to1';
  if (home === '~' || home.startsWith('~/')) home = path.join(os.homedir(), home.slice(1));
  home = path.resolve(home);

  let input = {};
  try {
    if (!process.stdin.isTTY) input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch { /* no input: fine */ }

  let roster = 10;
  try {
    const n = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'))?.memory?.roster;
    if (Number.isInteger(n) && n >= 0 && n <= 50) roster = n;
  } catch { /* defaults */ }

  const { buildContext, hookOutput } = await import('../lib/roster.mjs');
  const subagent = arg('--event') === 'subagent';
  const text = buildContext({ home, kind, cwd: input.cwd || process.cwd(), roster, subagent });
  if (text) process.stdout.write(JSON.stringify(hookOutput(text, subagent ? 'SubagentStart' : 'SessionStart')) + '\n');
} catch {
  /* never fail the session */
}
process.exit(0);
