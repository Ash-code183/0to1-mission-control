import { spawn } from 'node:child_process';
import { log } from '../lib/log.mjs';
import { parseFlags } from './lib/args.mjs';
import { machineKind } from './lib/home.mjs';

export default {
  name: 'open',
  summary: 'Show the dashboard address and open it in the browser',
  usage: '0to1 open [--print]',
  help: '--print  Only print the address.\nOn a server, use an SSH tunnel from your laptop: ssh -L 7777:127.0.0.1:7777 <server>',
  async run(argv, ctx) {
    const { flags } = parseFlags(argv, { bool: ['print'] });
    const url = ctx.engine.url();
    console.log(url);
    if (flags.print || process.env.MC_NO_OPEN === '1') return 0;
    if (machineKind() !== 'laptop') {
      const { port } = ctx.config.server;
      log.dim(`This machine has no desktop. From your laptop: ssh -L ${port}:127.0.0.1:${port} <this-server>  then open http://127.0.0.1:${port}`);
      return 0;
    }
    const opener = ctx.platform === 'darwin' ? 'open' : 'xdg-open';
    if (!ctx.which(opener)) return 0;
    const child = spawn(opener, [url], { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
    return 0;
  },
};
