import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { enabledModules } from '../lib/manifest.mjs';
import { log } from '../lib/log.mjs';
import { parseFlags } from './lib/args.mjs';
import { ENGINE_ID, logFile, serviceDefs } from './lib/proc.mjs';

export default {
  name: 'logs',
  summary: 'Show the log of the engine or of one service',
  usage: '0to1 logs [service] [-f] [-n <lines>]',
  help: 'With no name, it shows the engine log. -f follows the log. Names: 0to1 status',
  async run(argv, ctx) {
    const { flags, rest } = parseFlags(argv, { bool: ['f', 'follow'], str: ['n', 'lines'], alias: { f: 'follow', n: 'lines' } });
    const defs = serviceDefs(enabledModules(ctx.config, ctx.app), ctx.which);
    const want = rest[0] || ENGINE_ID;
    const id = want === ENGINE_ID ? ENGINE_ID : defs.find((d) => d.id === want || d.name === want)?.id;
    if (!id) { log.err(`No service "${want}". Known: ${[ENGINE_ID, ...defs.map((d) => d.id)].join(', ')}`); return 1; }
    const file = logFile(ctx.paths, id);
    if (!fs.existsSync(file)) { log.err(`No log yet: ${file}`); return 1; }
    const n = Math.max(1, Number(flags.lines) || 100);
    if (flags.follow) {
      const r = spawnSync('tail', ['-n', String(n), '-f', file], { stdio: 'inherit' });
      return r.status ?? 0;
    }
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    if (lines.at(-1) === '') lines.pop();
    console.log(lines.slice(-n).join('\n'));
    return 0;
  },
};
