// Private model catalog. Names here are what users type: `0to1 private <name>` / `--model private:<name>`.
// Prices are list prices in $ per 1M tokens (cin = input, cout = output, ccin = cached input).
import path from 'node:path';
import { readJson } from '../../../cli/lib/fsutil.mjs';

export const PROVIDERS = {
  venice: {
    label: 'Venice',
    api: 'https://api.venice.ai/api/v1',
    paidKey: 'VENICE_API_KEY',
    dailyPrefix: 'VENICE_DAILY_',
    dailyUnit: 'DIEM',
    paidUnit: 'USD',
    defaultModel: 'venice-glm-flash-uncensored',
    models: {
      'venice-glm-flash-uncensored': {
        upstream: 'openai/glm-5-3-flash-uncensored', think: false, cin: 0.165, cout: 0.55, ccin: 0.033, vision: true,
        label: 'GLM 5.3 Flash Uncensored (default: vision, tools, reasoning; $0.165 in / $0.55 out per 1M)',
      },
      'venice-qwen': {
        upstream: 'openai/qwen-3-6-plus', think: false, cin: 0.63, cout: 3.75, ccin: 0.06, vision: false,
        label: 'Qwen 3.6 Plus Uncensored (strongest coder; $0.63 in / $3.75 out per 1M)',
      },
      'venice-deepseek-flash': {
        upstream: 'openai/deepseek-v4-1-flash-uncensored', think: false, cin: 0.33, cout: 1.32, ccin: 0.00825, vision: true,
        label: 'DeepSeek V4.1 Flash Uncensored (vision, cheapest cached input; $0.33 in / $1.32 out per 1M)',
      },
    },
    // Short names and retired names → live model. Old pins and old commands keep working.
    aliases: {
      glm: 'venice-glm-flash-uncensored',
      qwen: 'venice-qwen',
      deepseek: 'venice-deepseek-flash',
      'venice-qwen-uncensored': 'venice-qwen',
      'venice-qwen-think': 'venice-qwen',
      'venice-heretic': 'venice-glm-flash-uncensored',
      'venice-abliterated': 'venice-glm-flash-uncensored',
    },
  },
  'openai-compatible': {
    label: 'Your endpoint',
    api: '', // config private.endpoint
    paidKey: 'PRIVATE_API_KEY',
    dailyPrefix: 'PRIVATE_DAILY_',
    dailyUnit: '',
    paidUnit: '',
    defaultModel: '',
    models: {},
    aliases: {},
  },
};

export const DEFAULT_CONTEXT = 200000;

export function activeProviderId(ctx) {
  const id = ctx.get('private.provider') || 'venice';
  if (!PROVIDERS[id]) throw new Error(`unknown private.provider "${id}" (use ${Object.keys(PROVIDERS).join(' or ')})`);
  return id;
}

const safeName = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '-');

/**
 * The active provider with user additions merged in.
 * <home>/private/models.json (optional): {"models": {"<name>": {"upstream": "openai/<id>", "label", "think", "cin", "cout", "ccin", "vision", "context"}}, "aliases": {"old": "name"}}
 */
export function activeProvider(ctx) {
  const id = activeProviderId(ctx);
  const base = PROVIDERS[id];
  const user = readJson(path.join(ctx.paths.private, 'models.json'), {});
  const prov = { ...base, id, models: { ...base.models }, aliases: { ...base.aliases, ...(user.aliases ?? {}) } };
  if (id === 'openai-compatible') {
    prov.api = String(ctx.get('private.endpoint') || '').replace(/\/+$/, '');
    const dm = ctx.get('private.defaultModel');
    // With your own endpoint, private.defaultModel is the model id at that endpoint.
    if (dm && !user.models?.[dm]) {
      prov.models[safeName(dm)] = { upstream: `openai/${dm}`, label: `${dm} (your endpoint)`, cin: 0, cout: 0, ccin: 0 };
      prov.defaultModel = safeName(dm);
    }
  }
  for (const [name, spec] of Object.entries(user.models ?? {})) {
    if (!spec?.upstream) continue;
    prov.models[safeName(name)] = { cin: 0, cout: 0, ccin: 0, label: name, ...spec };
  }
  const want = ctx.get('private.defaultModel');
  if (want && prov.models[safeName(want)]) prov.defaultModel = safeName(want);
  if (!prov.models[prov.defaultModel]) prov.defaultModel = Object.keys(prov.models)[0] || '';
  return prov;
}

/** Map a typed name (live, short or retired) to a live model name. → {name, spec, retiredFrom} or null */
export function resolveModel(prov, typed) {
  let name = typed;
  const seen = new Set();
  while (prov.aliases[name] && !seen.has(name)) { seen.add(name); name = prov.aliases[name]; }
  const spec = prov.models[name];
  if (!spec) return null;
  return { name, spec, retiredFrom: name !== typed ? typed : null };
}

/** For the model picker: [{id:'private:<name>', label}] — the default model first. */
export function privateModels(ctx) {
  const prov = activeProvider(ctx);
  const names = Object.keys(prov.models).sort((a, b) => Number(b === prov.defaultModel) - Number(a === prov.defaultModel));
  return names.map((name) => ({ id: `private:${name}`, label: `Private: ${prov.models[name].label || name}` }));
}
