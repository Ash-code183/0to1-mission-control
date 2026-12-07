// Non-secret settings in <home>/config.json. Dotted keys: get('server.port').
// Secrets never go here — see secrets.mjs.
import { paths } from './paths.mjs';
import { readJson, writeJson } from './fsutil.mjs';

export const DEFAULTS = {
  version: 1,
  owner: { name: '', timezone: '' },
  server: { bind: '127.0.0.1', port: 7777 },
  modules: { enabled: [] },
  agents: { autonomous: null },            // null = ask during setup; true = no per-action approval
  laptop: { host: '', user: '', handoffDir: '~/Desktop/0to1' },
  telegram: { groupId: '', ownerId: '' },
  private: { provider: 'venice', endpoint: '', defaultModel: '', readNormalMemory: true, importedSkills: [], importedMcp: [], packs: [] },
  packs: { enabled: [] },
  roles: { userAgents: [] },
  memory: { shared: true, roster: 10, summarize: 'haiku' },
  ops: { diskAlertPct: 85, keyExpiryAlertHours: 3, keyLowBalancePct: 20, healthIntervalSec: 300 },
};

function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

function merge(base, over) {
  if (Array.isArray(over) || typeof over !== 'object' || over === null) return over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = typeof v === 'object' && v !== null && !Array.isArray(v) && typeof base?.[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

export function loadConfig(p = paths()) {
  return merge(clone(DEFAULTS), readJson(p.config, {}));
}

export function saveConfig(cfg, p = paths()) {
  writeJson(p.config, cfg, 0o644);
}

export function getKey(cfg, key) {
  return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), cfg);
}

export function setKey(cfg, key, value) {
  const parts = key.split('.');
  let o = cfg;
  for (const k of parts.slice(0, -1)) {
    if (typeof o[k] !== 'object' || o[k] === null) o[k] = {};
    o = o[k];
  }
  o[parts.at(-1)] = value;
  return cfg;
}

/** Parse a CLI string value: numbers, booleans, JSON arrays/objects, else the raw string. */
export function parseValue(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  if (/^[[{]/.test(raw)) {
    try {
      return JSON.parse(raw);
    } catch {
      /* keep string */
    }
  }
  return raw;
}
