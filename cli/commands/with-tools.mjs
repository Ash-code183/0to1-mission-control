import { spawn } from 'node:child_process';
import { log } from '../lib/log.mjs';

export default {
  name: 'with-tools',
  summary: 'Run one program with your tool and model keys loaded',
  usage: '0to1 with-tools <command> [args...]',
  help: 'The keys reach only this one program. MCP servers start this way.\nExample: 0to1 with-tools npx -y tavily-mcp',
  async run(argv, ctx) {
    if (!argv.length) { log.err(`Usage: ${this.usage}`); return 2; }
    const env = { ...process.env, MC_HOME: ctx.paths.root, MC_APP: ctx.app, ...ctx.secrets.envFor(['models', 'tools']) };
    return new Promise((resolve) => {
      const child = spawn(argv[0], argv.slice(1), { stdio: 'inherit', env });
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { try { child.kill(sig); } catch { /* gone */ } });
      child.on('error', (err) => {
        log.err(err.code === 'ENOENT' ? `Command not found: ${argv[0]}` : err.message);
        resolve(err.code === 'ENOENT' ? 127 : 126);
      });
      child.on('exit', (code, signal) => resolve(signal ? 128 + 15 : code ?? 1));
    });
  },
};
