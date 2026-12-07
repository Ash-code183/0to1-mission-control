// `0to1 providers add|list|rm` — model providers for the router (<home>/providers.json).
import { readProviders, writeProviders, validateProvider, providersFile } from './lib/providers.mjs';

const STR = ['base-url', 'key-name', 'label', 'small-fast', 'auth', 'context', 'model'];
const BOOL = ['passthrough', 'keep-key', 'no-key'];

export function parseArgs(argv) {
  const flags = { model: [] };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { rest.push(a); continue; }
    let name = a.slice(2);
    let val;
    const eq = name.indexOf('=');
    if (eq > 0) { val = name.slice(eq + 1); name = name.slice(0, eq); }
    if (BOOL.includes(name)) { flags[name] = true; continue; }
    if (!STR.includes(name)) throw new Error(`unknown option --${name}`);
    val ??= argv[++i];
    if (val === undefined) throw new Error(`--${name} needs a value`);
    if (name === 'model') flags.model.push(val); else flags[name] = val;
  }
  return { flags, rest };
}

async function add(argv, ctx) {
  const { flags, rest } = parseArgs(argv);
  const id = rest[0] || (await ctx.ask('Provider id (short name, for example openrouter)', { required: true }));
  const doc = readProviders(ctx.paths);
  const prev = doc.providers[id] ?? {};
  const prov = { ...prev, models: { ...(prev.models ?? {}) } };
  prov.base_url = flags['base-url'] || prev.base_url
    || (await ctx.ask('Base URL of the Anthropic-compatible API', { required: true, env: 'MC_PROVIDER_BASE_URL' }));
  prov.key = flags['key-name'] || prev.key || `${id.toUpperCase().replace(/-/g, '_')}_API_KEY`;
  if (flags.label) prov.label = flags.label;
  if (flags.auth) prov.auth = flags.auth;
  if (flags['small-fast']) prov.small_fast_model = flags['small-fast'];
  if (flags.context) prov.context = Number(flags.context);
  if (flags.passthrough) prov.passthrough = true;
  for (const pair of flags.model) {
    const eq = pair.indexOf('=');
    if (eq < 1) throw new Error(`--model wants alias=model-id, got "${pair}"`);
    prov.models[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  if (!Object.keys(prov.models).length && ctx.isInteractive()) {
    const alias = await ctx.ask('First model alias (for example flash)', { required: true });
    prov.models[alias] = await ctx.ask(`Model id at the provider for "${alias}"`, { required: true });
  }
  const errs = validateProvider(id, prov);
  if (errs.length) { ctx.log.err(errs.join('\n  ')); return 2; }
  if (!flags['no-key']) {
    const has = ctx.secrets.has(prov.key);
    // Hidden prompt. Non-interactive: the value comes from the env variable with the secret's name.
    const value = await ctx.ask(`API key for ${id} (stored as ${prov.key}, input hidden)`, {
      secret: true, env: prov.key, required: !has, default: has ? 'keep' : '',
    });
    if (value && !(has && value === 'keep')) ctx.secrets.set('models', prov.key, value);
  }
  doc.providers[id] = prov;
  writeProviders(doc, ctx.paths);
  ctx.log.ok(`Provider ${id} saved: ${Object.keys(prov.models).length} model(s). Use it with: --model ${id}:<alias>`);
  return 0;
}

function list(ctx) {
  const doc = readProviders(ctx.paths);
  const ids = Object.keys(doc.providers);
  if (!ids.length) { ctx.log.info(`No providers yet. Add one: 0to1 providers add <id> --base-url <url> --model <alias>=<model-id>`); return 0; }
  for (const id of ids) {
    const prov = doc.providers[id];
    const key = ctx.secrets.has(prov.key) ? 'key set' : ctx.color.yellow('key missing');
    ctx.log.info(`${ctx.color.bold(id)}  ${prov.base_url}  ${prov.key} (${key})`);
    for (const [alias, spec] of Object.entries(prov.models ?? {})) {
      ctx.log.info(`  ${id}:${alias}  →  ${typeof spec === 'string' ? spec : spec.model}`);
    }
    const errs = validateProvider(id, prov);
    if (errs.length) ctx.log.warn(`  ${errs.join('; ')}`);
  }
  return 0;
}

function rm(argv, ctx) {
  const { flags, rest } = parseArgs(argv);
  const id = rest[0];
  const doc = readProviders(ctx.paths);
  if (!id || !doc.providers[id]) { ctx.log.err(`no provider "${id ?? ''}" in ${providersFile(ctx.paths)}`); return 1; }
  const keyName = doc.providers[id].key;
  delete doc.providers[id];
  writeProviders(doc, ctx.paths);
  const shared = Object.values(doc.providers).some((p) => p.key === keyName);
  if (!flags['keep-key'] && !shared && keyName) ctx.secrets.remove(keyName);
  ctx.log.ok(`Provider ${id} removed`);
  return 0;
}

export default {
  name: 'providers',
  summary: 'Add, list or remove model providers (OpenRouter, Mesh-style APIs, your own gateway)',
  usage: '0to1 providers add <id> --base-url <url> [--model <alias>=<model-id>]… [--small-fast <model-id>] [--key-name <NAME>] [--auth token|api-key] [--context <tokens>] [--label <text>] [--passthrough] [--no-key] | list | rm <id> [--keep-key]',
  async run(argv, ctx) {
    const [sub, ...rest] = argv;
    try {
      if (sub === 'add') return await add(rest, ctx);
      if (sub === 'list' || sub === 'ls' || sub === undefined) return list(ctx);
      if (sub === 'rm' || sub === 'remove') return rm(rest, ctx);
    } catch (err) {
      ctx.log.err(err.message);
      return 2;
    }
    ctx.log.info(`usage: ${this.usage}`);
    return 2;
  },
};
