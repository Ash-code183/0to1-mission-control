// `0to1 models` — everything the model picker shows.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CLAUDE_ALIASES, loadProviders } from './lib/providers.mjs';

/** [{group, id, label}] — plain Claude, providers, private models (when that module is installed). */
export async function allModels(ctx) {
  const out = CLAUDE_ALIASES.map((m) => ({ group: 'claude', id: m.id, label: m.label }));
  for (const m of loadProviders(ctx)) out.push({ group: 'provider', id: m.id, label: m.label });
  const priv = path.join(ctx.app, 'modules', 'private', 'lib', 'models.mjs');
  const on = ctx.config?.modules?.enabled;
  if (fs.existsSync(priv) && (!Array.isArray(on) || !on.length || on.includes('private'))) {
    try {
      const { privateModels } = await import(pathToFileURL(priv).href);
      for (const m of await privateModels(ctx)) out.push({ group: 'private', id: m.id, label: m.label });
    } catch (err) {
      ctx.log.warn(`private models not listed: ${err.message}`);
    }
  }
  return out;
}

export default {
  name: 'models',
  summary: 'List the models you can pick for a chat or task',
  usage: '0to1 models [--json]',
  async run(argv, ctx) {
    const models = await allModels(ctx);
    if (argv.includes('--json')) { console.log(JSON.stringify(models, null, 2)); return 0; }
    const titles = { claude: 'Your Claude account', provider: 'Providers (0to1 providers add)', private: 'Private models (0to1 private)' };
    const width = Math.max(...models.map((m) => m.id.length));
    for (const group of ['claude', 'provider', 'private']) {
      const rows = models.filter((m) => m.group === group);
      if (!rows.length) continue;
      ctx.log.info(ctx.color.bold(titles[group]));
      for (const m of rows) ctx.log.info(`  ${m.id.padEnd(width)}  ${m.label}`);
    }
    ctx.log.dim('Use one with: --model <id>   ("default" = no --model)');
    return 0;
  },
};
