import fs from 'node:fs';
import { SCOPES } from '../lib/secrets.mjs';
import { enabledModules, declaredSecrets } from '../lib/manifest.mjs';
import { log, color } from '../lib/log.mjs';
import { parseFlags, table } from './lib/args.mjs';

async function readStdinLine() {
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) data += chunk;
  return data.split(/\r?\n/)[0] ?? '';
}

/** Missing secrets per enabled module: [{module, name, scope, required, present, help, url}] */
export function secretReport(ctx) {
  const out = [];
  for (const m of enabledModules(ctx.config, ctx.app)) for (const s of m.requires?.secrets ?? []) {
    out.push({ module: m.id, name: s.name, scope: s.scope, required: !!s.required, present: ctx.secrets.has(s.name), help: s.help, url: s.url });
  }
  return out;
}

export default {
  name: 'secret',
  summary: 'Store API keys and tokens (values are never shown)',
  usage: '0to1 secret set <NAME> [core|models|tools] | list [--show-masked] [--json] | rm <NAME> | check',
  help: [
    'set    Reads the value from a hidden prompt, or from stdin: printf %s "$VALUE" | 0to1 secret set NAME',
    '       The value never goes on the command line.',
    'list   Shows names and scopes. --show-masked adds the last 4 characters.',
    'check  Shows which secrets the enabled modules need. Exit code 1 if a required one is missing.',
    '',
    'Scopes: core = the dashboard and every agent. models = model providers only. tools = only programs started with "0to1 with-tools".',
  ].join('\n'),
  async run(argv, ctx) {
    const { flags, rest } = parseFlags(argv, { bool: ['show-masked', 'json'] });
    const [sub = 'list', name, scopeArg, ...extra] = rest;

    if (sub === 'set') {
      if (!name) { log.err('Usage: 0to1 secret set <NAME> [core|models|tools]'); return 2; }
      if (extra.length || (scopeArg && !SCOPES.includes(scopeArg))) {
        log.err(`Give the name and the scope only (${SCOPES.join(', ')}). Do not put the value on the command line.`);
        return 2;
      }
      const declared = declaredSecrets(enabledModules(ctx.config, ctx.app)).find((s) => s.name === name);
      const current = ctx.secrets.list().find((s) => s.name === name);
      const scope = scopeArg || declared?.scope || current?.scope || 'tools';
      let value;
      if (process.stdin.isTTY) value = await ctx.ask(`Value for ${name} (hidden)`, { secret: true, required: true });
      else value = await readStdinLine();
      if (!value) { log.err('Empty value. Nothing saved.'); return 2; }
      ctx.secrets.set(scope, name, value);
      log.ok(`Saved ${name} in scope ${scope}.`);
      if (scope === 'core') log.dim('Restart to apply: 0to1 restart');
      return 0;
    }

    if (sub === 'list') {
      const items = ctx.secrets.list().map((s) => (flags['show-masked'] ? { ...s, masked: ctx.secrets.mask(ctx.secrets.get(s.name)) } : s));
      if (flags.json) { console.log(JSON.stringify(items, null, 2)); return 0; }
      if (!items.length) { console.log('No secrets stored. Add one: 0to1 secret set <NAME>'); return 0; }
      const head = flags['show-masked'] ? ['NAME', 'SCOPE', 'VALUE'] : ['NAME', 'SCOPE'];
      console.log(table([head, ...items.map((s) => (flags['show-masked'] ? [s.name, s.scope, s.masked] : [s.name, s.scope]))]));
      return 0;
    }

    if (sub === 'rm') {
      if (!name) { log.err('Usage: 0to1 secret rm <NAME>'); return 2; }
      if (!ctx.secrets.remove(name)) { log.err(`No secret named ${name}.`); return 1; }
      log.ok(`Removed ${name}.`);
      return 0;
    }

    if (sub === 'check') {
      const report = secretReport(ctx);
      const problems = [];
      for (const d of [ctx.paths.secretsDir]) {
        const mode = fs.existsSync(d) ? fs.statSync(d).mode & 0o777 : null;
        if (mode !== null && mode !== 0o700) problems.push(`${d} has mode ${mode.toString(8)}; it must be 700`);
      }
      for (const s of SCOPES) {
        const f = ctx.secrets.file(s);
        if (fs.existsSync(f) && (fs.statSync(f).mode & 0o777) !== 0o600) problems.push(`${f} must have mode 600`);
      }
      const missing = report.filter((r) => r.required && !r.present);
      if (flags.json) {
        console.log(JSON.stringify({ ok: !missing.length && !problems.length, secrets: report.map(({ help, url, ...r }) => r), problems }, null, 2));
        return missing.length || problems.length ? 1 : 0;
      }
      if (report.length) {
        console.log(table([['MODULE', 'NAME', 'SCOPE', 'NEEDED', 'STATUS'], ...report.map((r) => [r.module, r.name, r.scope, r.required ? 'required' : 'optional', r.present ? color.green('set') : r.required ? color.red('missing') : color.dim('not set')])]));
      } else console.log('The enabled modules need no secrets.');
      for (const m of missing) log.err(`${m.name} is missing (module ${m.module}). Run: 0to1 secret set ${m.name}${m.url ? `   Get it here: ${m.url}` : ''}`);
      for (const pr of problems) log.err(pr);
      if (!missing.length && !problems.length) log.ok('All required secrets are set.');
      return missing.length || problems.length ? 1 : 0;
    }

    log.err(`Unknown subcommand "${sub}". Usage: ${this.usage}`);
    return 2;
  },
};
