import { parseValue } from '../lib/config.mjs';
import { log } from '../lib/log.mjs';
import { parseFlags } from './lib/args.mjs';

function flatten(obj, prefix = '', out = []) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out.push([key, v]);
  }
  return out;
}

export default {
  name: 'config',
  summary: 'Read and change settings',
  usage: '0to1 config list [--json] | get <key> | set <key> <value>',
  help: 'Keys use dots: server.port, owner.name. Secrets do not go here. Use: 0to1 secret set',
  async run(argv, ctx) {
    const { flags, rest } = parseFlags(argv, { bool: ['json'] });
    const [sub = 'list', key, ...vals] = rest;
    if (sub === 'list') {
      if (flags.json) console.log(JSON.stringify(ctx.config, null, 2));
      else for (const [k, v] of flatten(ctx.config)) console.log(`${k} = ${JSON.stringify(v)}`);
      return 0;
    }
    if (sub === 'get') {
      if (!key) { log.err('Usage: 0to1 config get <key>'); return 2; }
      const v = ctx.get(key);
      if (v === undefined) { log.err(`No setting "${key}".`); return 1; }
      console.log(typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v));
      return 0;
    }
    if (sub === 'set') {
      if (!key || vals.length !== 1) { log.err('Usage: 0to1 config set <key> <value>'); return 2; }
      if (/(token|secret|password|api_?key)$/i.test(key)) {
        log.err('This looks like a secret. Secrets do not go in the config file. Use: 0to1 secret set <NAME>');
        return 2;
      }
      const value = parseValue(vals[0]);
      ctx.set(key, value);
      log.ok(`${key} = ${JSON.stringify(value)}`);
      if (key === 'server.bind' && value === '0.0.0.0') {
        log.warn('WARNING: bind 0.0.0.0 opens the dashboard to every network this machine is on.');
        log.warn('The dashboard has no login. Use 127.0.0.1 with an SSH tunnel or a private network (VPN).');
      }
      if (key.startsWith('server.')) log.dim('Restart to apply: 0to1 restart');
      return 0;
    }
    log.err(`Unknown subcommand "${sub}". Usage: ${this.usage}`);
    return 2;
  },
};
