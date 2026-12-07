import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { log } from '../lib/log.mjs';
import { engineTmuxSocket } from '../lib/engine.mjs';

export default {
  name: 'attach',
  summary: 'Open an agent terminal (tmux) in this terminal',
  usage: '0to1 attach [session]',
  help: 'With no name, it lists the sessions. Leave a session with Ctrl+B then D.',
  async run(argv, ctx) {
    if (!ctx.which('tmux')) { log.err('tmux is not installed.'); return 1; }
    const env = ctx.engine.env();
    // The engine keeps its tmux server on a private socket under its root (same rule as the engine).
    const sock = engineTmuxSocket(ctx.paths);
    if (!fs.existsSync(sock)) { log.info('No agent terminals are running (the dashboard has not started any).'); return 0; }
    const base = ['-S', sock];
    const args = argv[0] ? [...base, 'attach-session', '-t', argv[0]] : [...base, 'list-sessions'];
    const r = spawnSync('tmux', args, { stdio: 'inherit', env });
    if (!argv[0] && r.status === 0) log.dim('Attach to one: 0to1 attach <session>');
    if (!argv[0] && r.status !== 0) log.info('No agent terminals are running.');
    return r.status ?? 1;
  },
};
