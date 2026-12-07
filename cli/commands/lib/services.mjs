// The integrations of `0to1 connect <service>`. The optional steps of `0to1 setup` run the same code.
// Each service maps onto code that a module already has (its setup hook or its command). Nothing
// here stores a key by itself except the plain "one key" services (Tavily, Exa, Cursor).
//
// A secret never comes from the command line. It comes from a hidden prompt, or (without a terminal,
// or with --from-env) from the environment variable named in `env`.
//
// run(ctx, o) → { status: 'done' | 'skipped' | 'pending' | 'deferred', detail }
//   o.inSetup   true inside `0to1 setup`: module hooks and the boot service wait for the last step
//   o.inStep    true when a setup step runs several services: ask "add this one?" first
//   o.noStart   do not start the private proxy
//   o.hooksRun  Set of module ids whose setup hook already ran in this session
//   o.state     the setup state (for the link consent)
//   o.deps      { command, setup, installService, sendTelegram, tailscaleSteps, tailscaleConnect } (tests inject fakes)
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../../lib/fsutil.mjs';
import { log, color } from '../../lib/log.mjs';
import { kindOf } from './home.mjs';
import { installedMode } from './svc.mjs';
import { runImport, importDone } from './svc-import.mjs';
import { runPacks, packsDone } from './svc-packs.mjs';
import { CLAUDE_TOKEN, claudeAuth, claudeConnected } from './claude-auth.mjs';
import { envSet, findModule, isEnabled, enableModule, disableModules, moduleCommand, moduleSetup, moduleExport, applyModules } from './apply.mjs';

const done = (detail = '') => ({ status: 'done', detail });
const skipped = (detail = '') => ({ status: 'skipped', detail });
const pending = (detail = '') => ({ status: 'pending', detail });

/** What CheapTokens is, in plain words. Facts from https://cheaptokens.ai (checked 2026-12-07). */
export const CHEAPTOKENS_LINES = [
  'CheapTokens (https://cheaptokens.ai) resells same-day Venice API keys at a discount.',
  'Each key stops working at 00:00 UTC. The unused balance goes to zero.',
  'The discount grows through the UTC day (up to 90% off from 23:00 UTC). No subscription. No refunds. Credits can sell out.',
  'Buy a key at https://cheaptokens.ai/buy (card or USDC). The "Reserve" page offers recurring credits.',
];
export const CHEAPTOKENS_NOTE = 'This is one option, not a recommendation. A paid Venice key (https://venice.ai/settings/api) does not expire.';

/** The default helpers: real module code. Tests replace them. */
export const DEPS = {
  command: moduleCommand,
  setup: moduleSetup,
  async installService(ctx) {
    const { runInstall } = await import('../service.mjs');
    return runInstall(ctx);
  },
  async sendTelegram(ctx, args) {
    const send = await moduleExport(ctx, 'ops', 'lib/alerts.mjs', 'sendTelegram');
    return send ? send(args) : { ok: false, error: 'the ops module is not part of this install' };
  },
  async tailscaleSteps(ctx) {
    const steps = await moduleExport(ctx, 'bridge', 'lib/bridge.mjs', 'tailscaleSteps');
    return steps ? steps(ctx.platform) : [];
  },
  /** The guided Tailscale flow of the bridge module. → { status, detail }, or null when this install has no such code. */
  async tailscaleConnect(ctx, opts) {
    const connect = await moduleExport(ctx, 'bridge', 'lib/tailscale.mjs', 'connectTailscale');
    return connect ? connect(ctx, opts) : null;
  },
};

/** Set env variables for one call, then put the old values back. `undefined` removes a variable. */
async function withEnv(vars, fn) {
  const old = {};
  for (const [k, v] of Object.entries(vars)) {
    old[k] = process.env[k];
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

/**
 * Turn the module on. → { ok, added }. ok false = this install has no such module, or the module is
 * off and MC_MODULES chose the modules for this setup run (o.keepModules).
 */
function turnOn(ctx, id, o = {}) {
  if (o.keepModules && !isEnabled(ctx, id)) return { ok: false, added: [] };
  const added = enableModule(ctx, id);
  if (added === null) return { ok: false, added: [] };
  if (added.length) log.ok(`Turned on: ${added.join(', ')}.`);
  return { ok: true, added };
}

/** A module this service needs is missing, or it is off and MC_MODULES keeps it off. → reason or ''. */
function blocked(ctx, o, id, name) {
  if (!findModule(ctx, id)) return `this install has no ${name} module`;
  if (o.keepModules && !isEnabled(ctx, id)) return `the ${name} module is off (MC_MODULES)`;
  return '';
}

async function hook(ctx, o, id) {
  const r = await o.deps.setup(ctx, id);
  o.hooksRun?.add(id);
  return r;
}

/** Outside setup: run the hooks of the changed modules now and refresh the plugin list. */
async function finishModules(ctx, o, ids) {
  if (o.inSetup) return;
  await applyModules(ctx, o.state ?? {}, ids, { hooksRun: o.hooksRun });
  log.dim('  To apply it to a running dashboard: 0to1 restart');
}

// ── one hidden key ────────────────────────────────────────────────────────────
async function oneKey(ctx, o, { name, scope, module, url, help, restart }) {
  const live = ctx.isInteractive();
  const has = ctx.secrets.has(name);
  if (module && o.keepModules && findModule(ctx, module) && !isEnabled(ctx, module)) return skipped(`the ${module} module is off (MC_MODULES)`);
  if (!live && !envSet(name)) return has ? done(`${name} is stored`) : skipped(`no value in the environment variable ${name}`);
  if (live) {
    if (help) console.log(`  ${help}`);
    if (url) console.log(`  Get the key here: ${url}`);
  }
  const v = await ctx.ask(`  ${name} (hidden, Enter to skip)`, { secret: true, env: name, default: has ? ctx.secrets.get(name) : '' });
  if (!v) return skipped(`no ${name}`);
  ctx.secrets.set(scope, name, v.trim());
  log.ok(`Stored ${name} (${scope} secret).`);
  if (module) {
    const on = turnOn(ctx, module, o);
    if (on.ok) await finishModules(ctx, o, [module]);
  } else if (restart && !o.inSetup) log.dim('  To apply it to a running dashboard: 0to1 restart');
  return done(`${name} is stored`);
}

// ── Venice / CheapTokens ──────────────────────────────────────────────────────
function privateEndpointSet(ctx) {
  return ctx.get('private.provider') === 'openai-compatible' && !!ctx.get('private.endpoint');
}

/** A key for private mode exists: the paid key, or a daily key that has not expired. Reads names only. */
export function privateKeyPresent(ctx, now = Date.now()) {
  if (ctx.secrets.has('VENICE_API_KEY')) return true;
  const doc = readJson(path.join(ctx.paths.private, 'pools.json'), {});
  for (const pool of Object.values(doc.providers ?? {})) for (const s of pool.slots ?? []) {
    const t = Date.parse(s.expires ?? '');
    if (ctx.secrets.has(s.name) && (!Number.isFinite(t) || t > now)) return true;
  }
  return false;
}

async function venice(ctx, o) {
  const live = ctx.isInteractive();
  const off = blocked(ctx, o, 'private', 'private');
  if (off) return (o.inSetup ? skipped : pending)(off);
  const wantDaily = live || envSet('MC_NEW_KEY');
  const wantPaid = live || envSet('VENICE_API_KEY');
  if (!wantDaily && !wantPaid) {
    return privateKeyPresent(ctx) || privateEndpointSet(ctx) ? done('a private key is stored') : skipped('no value in the environment variable MC_NEW_KEY (daily key) or VENICE_API_KEY (paid key)');
  }
  if (live) {
    for (const l of CHEAPTOKENS_LINES) console.log(`  ${l}`);
    console.log(`  ${color.dim(CHEAPTOKENS_NOTE)}`);
    console.log('  Mission Control adds a CheapTokens key as a daily key. The ops watcher warns you before it expires.');
  }
  const on = turnOn(ctx, 'private', o);
  await hook(ctx, o, 'private'); // folders and settings: the key commands need them
  let added = 0;
  if (live ? await ctx.confirm('  Add a daily key now?', true) : envSet('MC_NEW_KEY')) {
    if ((await o.deps.command(ctx, 'private', 'keys', ['add', '--daily', '--no-restart'])) === 0) added++;
  }
  if (live ? await ctx.confirm('  Add a paid Venice key as the fallback? It does not expire.', false) : envSet('VENICE_API_KEY')) {
    // The key command reads its value from MC_NEW_KEY. The paid key comes from VENICE_API_KEY.
    const vars = live ? { MC_NEW_KEY: undefined } : { MC_NEW_KEY: process.env.VENICE_API_KEY };
    if ((await withEnv(vars, () => o.deps.command(ctx, 'private', 'keys', ['add', '--no-restart']))) === 0) added++;
  }
  if (!added && live && (await ctx.confirm('  Use your own OpenAI-compatible endpoint instead?', false))) {
    const url = await ctx.ask('  Base URL of the endpoint (example: http://127.0.0.1:8000/v1)', { validate: (v) => (/^https?:\/\//.test(v) ? '' : 'it starts with http:// or https://') });
    const model = url ? await ctx.ask('  Model id at that endpoint') : '';
    if (url && model) {
      ctx.set('private.provider', 'openai-compatible');
      ctx.set('private.endpoint', url);
      ctx.set('private.defaultModel', model);
      await o.deps.setup(ctx, 'private');
      added++;
    }
  }
  if (!added && !privateKeyPresent(ctx) && !privateEndpointSet(ctx)) {
    disableModules(ctx, on.added.filter((id) => id === 'private'));
    return skipped('no key was added');
  }
  if (!added) return done('a private key is stored');
  if (o.noStart) log.dim('  Start the private proxy: 0to1 private up');
  else {
    try {
      if ((await o.deps.command(ctx, 'private', 'private', ['up'])) !== 0) log.warn('The private proxy did not start. Start it later: 0to1 private up');
    } catch (err) {
      log.warn(`The private proxy did not start (${err.message}). Start it later: 0to1 private up`);
    }
  }
  if (!o.inSetup && on.added.length) await applyModules(ctx, o.state ?? {}, on.added, { hooksRun: o.hooksRun });
  return done('private models are ready');
}

// ── Telegram ──────────────────────────────────────────────────────────────────
export function telegramComplete(ctx) {
  return ctx.secrets.has('TELEGRAM_BOT_TOKEN') && !!ctx.get('telegram.ownerId') && !!ctx.get('telegram.groupId');
}

async function telegram(ctx, o) {
  const live = ctx.isInteractive();
  const off = blocked(ctx, o, 'telegram', 'Telegram');
  if (off) return (o.inSetup ? skipped : pending)(off);
  if (!live && !envSet('TELEGRAM_BOT_TOKEN') && !ctx.secrets.has('TELEGRAM_BOT_TOKEN')) return skipped('no value in the environment variable TELEGRAM_BOT_TOKEN');
  const on = turnOn(ctx, 'telegram', o);
  // The module's setup asks for the token (hidden), your user ID and the group ID. Both spellings of
  // the two ID variables work.
  const alias = {};
  if (!envSet('MC_TELEGRAM_OWNER_ID') && envSet('MC_CFG_TELEGRAM_OWNERID')) alias.MC_TELEGRAM_OWNER_ID = process.env.MC_CFG_TELEGRAM_OWNERID;
  if (!envSet('MC_TELEGRAM_GROUP_ID') && envSet('MC_CFG_TELEGRAM_GROUPID')) alias.MC_TELEGRAM_GROUP_ID = process.env.MC_CFG_TELEGRAM_GROUPID;
  await withEnv(alias, () => hook(ctx, o, 'telegram'));
  if (!telegramComplete(ctx)) {
    const missing = [!ctx.secrets.has('TELEGRAM_BOT_TOKEN') && 'the bot token', !ctx.get('telegram.ownerId') && 'your user ID', !ctx.get('telegram.groupId') && 'the group ID'].filter(Boolean);
    disableModules(ctx, on.added.filter((id) => id === 'telegram'));
    return (live ? pending : skipped)(`still missing: ${missing.join(', ')}`);
  }
  if (live && (await ctx.confirm('  Send a test message to your Telegram group now?', true))) {
    const r = await o.deps.sendTelegram(ctx, { token: ctx.secrets.get('TELEGRAM_BOT_TOKEN'), chatId: ctx.get('telegram.groupId'), text: 'Mission Control is connected to this group.' });
    if (r.ok) log.ok('Test message sent. Look in your Telegram group.');
    else log.warn(`The test message did not arrive (${r.error}). Check that the bot is an admin of the group.`);
  }
  if (!o.inSetup && on.added.length) await applyModules(ctx, o.state ?? {}, on.added, { hooksRun: o.hooksRun });
  if (!o.inSetup) log.dim('  To start the Telegram client: 0to1 restart');
  return done('Telegram is set');
}

// ── laptop bridge + Tailscale ─────────────────────────────────────────────────
/** JSON output of a tailscale command, or null (not installed, not running, not JSON). */
function tailscaleJson(ctx, args) {
  if (!ctx.which('tailscale')) return null;
  const r = ctx.sh('tailscale', args, { timeout: 8000 });
  if (r.code !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

/** Tailscale is connected on this machine (`tailscale status --json` → BackendState "Running"). */
export function tailscaleUp(ctx) {
  return tailscaleJson(ctx, ['status', '--json'])?.BackendState === 'Running';
}

/** `tailscale serve` forwards to this local port (any Proxy target in the serve config that ends with the port). */
export function serveHasPort(doc, port) {
  const hit = (o) => !!o && typeof o === 'object' && Object.entries(o).some(([k, v]) => (k === 'Proxy' && typeof v === 'string' ? new RegExp(`:${Number(port)}(/.*)?$`).test(v) : hit(v)));
  return hit(doc);
}

/**
 * Remote access is set up. A server: Tailscale runs and serve shares the dashboard port, or the user
 * chose the SSH tunnel (config remote.mode). A laptop needs no shared dashboard: Tailscale runs.
 */
export function remoteReady(ctx) {
  if (kindOf(ctx) !== 'server') return tailscaleUp(ctx);
  if (ctx.get('remote.mode') === 'ssh-tunnel') return true;
  return tailscaleUp(ctx) && serveHasPort(tailscaleJson(ctx, ['serve', 'status', '--json']), ctx.config.server.port);
}

/**
 * Guided: install (with consent), `tailscale up`, then `tailscale serve` for the dashboard. Never Funnel.
 * The steps live in the bridge module (lib/tailscale.mjs). opts.serve false = connect only.
 */
async function tailscale(ctx, o, opts = {}) {
  const serve = opts.serve ?? kindOf(ctx) === 'server';
  const res = await o.deps.tailscaleConnect?.(ctx, { serve, where: kindOf(ctx) });
  if (res) return res.status === 'done' ? done(res.detail) : pending(res.detail);
  // An install without that code: print the steps. The user runs them.
  if (tailscaleUp(ctx)) { log.ok('Tailscale runs on this machine.'); return done('Tailscale runs on this machine'); }
  const steps = await o.deps.tailscaleSteps(ctx);
  log.info('Tailscale is a private network between your machines. Run these steps yourself:');
  steps.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
  if (!steps.length) console.log('  Install it from https://tailscale.com/download and sign in on both machines.');
  log.dim('  Then run: 0to1 connect tailscale');
  return pending('Tailscale does not run on this machine yet');
}

async function laptop(ctx, o) {
  const live = ctx.isInteractive();
  const off = blocked(ctx, o, 'bridge', 'laptop bridge');
  if (off) return (o.inSetup ? skipped : pending)(off);
  const hostEnv = envSet('MC_LAPTOP_HOST') || envSet('MC_CFG_LAPTOP_HOST');
  if (!live && !hostEnv) return ctx.get('laptop.host') && isEnabled(ctx, 'bridge') ? done('a laptop is set') : skipped('no value in the environment variable MC_LAPTOP_HOST');
  const on = turnOn(ctx, 'bridge', o);
  // Tailscale gives the laptop a name that this machine can reach. With it up, the pairing lists the devices by name.
  if (live && !tailscaleUp(ctx) && (await ctx.confirm('  Set up Tailscale first? (a free private network between the two machines; recommended)', false))) await tailscale(ctx, o, { serve: false });
  const alias = !envSet('MC_LAPTOP_HOST') && envSet('MC_CFG_LAPTOP_HOST') ? { MC_LAPTOP_HOST: process.env.MC_CFG_LAPTOP_HOST } : {};
  const code = await withEnv(alias, () => o.deps.command(ctx, 'bridge', 'bridge', ['pair']));
  ctx.reloadConfig?.();
  if (!ctx.get('laptop.host')) {
    disableModules(ctx, on.added.filter((id) => id === 'bridge'));
    return (live ? pending : skipped)('no laptop was set');
  }
  await finishModules(ctx, o, on.added.length ? on.added : ['bridge']);
  if (code === 0) return done('the laptop is connected');
  return { ...done('the laptop is saved, but the connection test failed. Test again: 0to1 bridge pair'), warn: true };
}

// ── more model providers ──────────────────────────────────────────────────────
function openrouterSet(ctx) {
  return ctx.secrets.has('OPENROUTER_API_KEY') && !!readJson(path.join(ctx.paths.root, 'providers.json'), {})?.providers?.openrouter;
}

async function openrouter(ctx, o) {
  const live = ctx.isInteractive();
  const off = blocked(ctx, o, 'router', 'model router');
  if (off) return (o.inSetup ? skipped : pending)(off);
  if (!live && !envSet('OPENROUTER_API_KEY')) return openrouterSet(ctx) ? done('OpenRouter is set') : skipped('no value in the environment variable OPENROUTER_API_KEY');
  if (live && o.inStep && !(await ctx.confirm('  Add an OpenRouter key now?', true))) return skipped('not now');
  if (live) console.log('  Get the key here: https://openrouter.ai/keys');
  const on = turnOn(ctx, 'router', o);
  const code = await o.deps.command(ctx, 'router', 'providers', ['add', 'openrouter', '--base-url', 'https://openrouter.ai/api', '--label', 'OpenRouter', '--auth', 'token', '--passthrough']);
  if (code !== 0 || !ctx.secrets.has('OPENROUTER_API_KEY')) return (live ? pending : skipped)('OpenRouter was not saved');
  if (on.added.length) await finishModules(ctx, o, on.added);
  log.dim('  Use a model: pick "openrouter:<model id>" in the model menu, or add a short name: 0to1 providers add openrouter --model <name>=<model id>');
  return done('OpenRouter is set');
}

// ── video crew ────────────────────────────────────────────────────────────────
const videoDir = (ctx) => path.join(ctx.paths.root, 'crews', 'video');

async function video(ctx, o) {
  const off = blocked(ctx, o, 'crews-video', 'video crew');
  if (off) return (o.inSetup ? skipped : pending)(off);
  const on = turnOn(ctx, 'crews-video', o);
  await hook(ctx, o, 'crews-video'); // asks before it downloads anything
  if (!fs.existsSync(videoDir(ctx))) {
    disableModules(ctx, on.added.filter((id) => id === 'crews-video'));
    return pending('the video crew was not downloaded');
  }
  if (!o.inSetup && on.added.length) await applyModules(ctx, o.state ?? {}, on.added, { hooksRun: o.hooksRun });
  return done('the video crew is installed');
}

// ── Obscura (fast headless browser for agents) ───────────────────────────────
export const OBSCURA_LINES = [
  'Obscura is a fast, open-source headless browser for agents (Apache-2.0).',
  'Agents read and extract many public pages quickly, without a Chromium process.',
  'Use Playwright for interactive UI tests and exact screenshots of your own app.',
  'Stealth stays off. Never use it to get past a login, paywall, CAPTCHA, rate limit or a site\'s terms.',
];

async function obscura(ctx, o) {
  const off = blocked(ctx, o, 'tools', 'tools');
  if (off) return (o.inSetup ? skipped : pending)(off);
  const live = ctx.isInteractive();
  if (!live && !envSet('MC_OBSCURA')) return skipped('set MC_OBSCURA=1 to install it without questions');
  if (live) {
    for (const l of OBSCURA_LINES) console.log(`  ${l}`);
    if (!(await ctx.confirm('  Install Obscura now? (download about 70 MB, checked against its published checksums)', true))) return skipped('you chose not to install it');
  }
  const lib = await moduleExport(ctx, 'tools', 'lib/obscura.mjs', 'install');
  if (!lib) return pending('the tools module is not part of this install');
  try {
    const r = await (o.deps?.obscuraInstall ?? lib)(ctx);
    log.ok(`Obscura ${r.version} installed (${r.mode === 'docker' ? 'Docker image: the native build needs a newer glibc' : 'native'}).`);
  } catch (err) {
    log.warn(err.message);
    return pending('not installed');
  }
  const on = turnOn(ctx, 'tools', o);
  if (on.ok) await finishModules(ctx, o, ['tools']);   // registers the MCP server with Claude Code
  return done('Obscura is installed; private chats get it on their next start');
}

// ── start on boot ─────────────────────────────────────────────────────────────
async function autostart(ctx, o) {
  const live = ctx.isInteractive();
  if (installedMode(ctx)) { log.ok('A boot service is installed. To refresh it: 0to1 service install'); return done('a boot service is installed'); }
  if (o.inSetup) {
    const want = envSet('MC_INSTALL_SERVICE') ? process.env.MC_INSTALL_SERVICE === '1' : live;
    if (!want) return skipped('no boot service');
    log.info('  Setup installs the boot service in the last step.');
    return { status: 'deferred', detail: 'the boot service is installed in the last step' };
  }
  if (!ctx.engine.binary()) return pending('the engine is not installed yet. Run: 0to1 setup');
  const code = await o.deps.installService(ctx);
  return code === 0 ? done('Mission Control starts at boot') : pending('the boot service was not installed');
}

// ── Claude account ────────────────────────────────────────────────────────────
async function claude(ctx) {
  const r = await claudeAuth(ctx, { reconfigure: true });
  return r.connected ? done(r.how === 'token' ? 'a Claude token is stored' : 'agents use the Claude Code login on this machine') : pending('Claude is not connected');
}

/**
 * Every service, in the order `0to1 connect` lists them.
 * step: the setup step this service belongs to (null = none). primary: false = the service helps the
 * step but does not finish it. env: the variables --from-env reads (secret: true = a secret value).
 */
export const SERVICES = [
  { id: 'claude', title: 'Claude account', step: 'claude', what: 'Your Claude account for every agent.',
    env: [{ name: CLAUDE_TOKEN, secret: true, what: 'token from "claude setup-token"' }],
    detect: (ctx) => claudeConnected(ctx), run: claude },
  { id: 'import', title: 'Your Claude Code setup', step: 'import', what: 'Bring in your skills, agents, plugins, MCP servers, memories and past chats.',
    env: [{ name: 'MC_IMPORT', what: '"local" = this machine, "laptop" = copy from the laptop bridge; imports with safe defaults' }],
    detect: (ctx) => importDone(ctx), run: runImport },
  { id: 'packs', title: 'Skill packs', step: 'packs', what: 'Community skill packs and extra MCP servers, from their official sources.',
    env: [{ name: 'MC_PACKS', what: 'comma list of pack ids to install (see: 0to1 packs list)' }],
    detect: (ctx) => packsDone(ctx), run: runPacks },
  { id: 'tavily', title: 'Tavily web search', step: 'search', what: 'Agents can search the web. Free plan: 1,000 searches a month.',
    env: [{ name: 'TAVILY_API_KEY', secret: true, what: 'Tavily API key' }],
    detect: (ctx) => ctx.secrets.has('TAVILY_API_KEY'),
    run: (ctx, o) => oneKey(ctx, o, { name: 'TAVILY_API_KEY', scope: 'tools', module: 'tools', url: 'https://app.tavily.com', help: 'Tavily: web search for agents. The free plan gives 1,000 searches a month.' }) },
  { id: 'exa', title: 'Exa semantic search', step: 'search', what: 'Agents can find pages by meaning: "pages like this one", code examples.',
    env: [{ name: 'EXA_API_KEY', secret: true, what: 'Exa API key' }],
    detect: (ctx) => ctx.secrets.has('EXA_API_KEY'),
    run: (ctx, o) => oneKey(ctx, o, { name: 'EXA_API_KEY', scope: 'tools', module: 'tools', url: 'https://dashboard.exa.ai/api-keys', help: 'Exa: semantic search for agents (pages like this one, code examples). Optional.' }) },
  { id: 'venice', aliases: ['cheaptokens'], title: 'Private and cheap models (Venice keys)', step: 'cheap-models',
    what: 'Private models on your own key: daily keys from cheaptokens.ai, a paid Venice key, or both.',
    env: [{ name: 'MC_NEW_KEY', secret: true, what: 'a daily Venice key (for example from cheaptokens.ai); it expires at 00:00 UTC' }, { name: 'VENICE_API_KEY', secret: true, what: 'a paid Venice key; the fallback that does not expire' }],
    detect: (ctx) => privateKeyPresent(ctx) || privateEndpointSet(ctx), run: venice },
  { id: 'telegram', title: 'Telegram', step: 'telegram', what: 'Run and watch your agents from your phone.',
    env: [{ name: 'TELEGRAM_BOT_TOKEN', secret: true, what: 'bot token from @BotFather' }, { name: 'MC_TELEGRAM_OWNER_ID', what: 'your Telegram user ID' }, { name: 'MC_TELEGRAM_GROUP_ID', what: 'the group ID (starts with -100)' }, { name: 'MC_TELEGRAM_BUILD', what: '1 = build the Telegram client' }],
    detect: (ctx) => telegramComplete(ctx) && isEnabled(ctx, 'telegram'), run: telegram },
  { id: 'laptop', title: 'Laptop bridge', step: 'laptop', what: 'Handoff files land on your laptop, and agents can use a browser you can watch.',
    env: [{ name: 'MC_LAPTOP_HOST', what: 'laptop host name or address' }, { name: 'MC_LAPTOP_USER', what: 'user name on the laptop' }, { name: 'MC_LAPTOP_HANDOFF_DIR', what: 'handoff folder on the laptop' }],
    detect: (ctx) => !!ctx.get('laptop.host') && isEnabled(ctx, 'bridge'), run: laptop },
  { id: 'tailscale', title: 'Tailscale', step: 'remote', what: 'Open the dashboard from your laptop or phone over a private network (Tailscale serve), or choose the SSH tunnel. Never public.',
    env: [], detect: (ctx) => remoteReady(ctx), run: tailscale },
  { id: 'openrouter', title: 'OpenRouter', step: 'providers', what: 'Many more models through one key.',
    env: [{ name: 'OPENROUTER_API_KEY', secret: true, what: 'OpenRouter API key' }],
    detect: (ctx) => openrouterSet(ctx), run: openrouter },
  { id: 'cursor', title: 'Cursor', step: 'providers', what: 'A second model for reviews (the dispatch-cursor skill).',
    env: [{ name: 'CURSOR_API_KEY', secret: true, what: 'Cursor API key' }],
    detect: (ctx) => ctx.secrets.has('CURSOR_API_KEY'),
    run: (ctx, o) => oneKey(ctx, o, { name: 'CURSOR_API_KEY', scope: 'core', url: 'https://cursor.com/dashboard', help: 'Cursor: only for second-model reviews with the dispatch-cursor skill.', restart: true }) },
  { id: 'obscura', title: 'Obscura fast browser', step: 'search', what: 'Agents read and extract many web pages fast (no Chromium). Free, open source.',
    env: [{ name: 'MC_OBSCURA', what: '1 = install Obscura during "0to1 setup --yes" or "connect --from-env"' }],
    detect: (ctx) => fs.existsSync(path.join(ctx.paths.bin, 'obscura')), run: obscura },
  { id: 'video', title: 'Video crew', step: null, what: 'Agents that make short brand videos. Paid media APIs: a 15-second post costs about $2 to $5.',
    env: [{ name: 'MC_VIDEO_INSTALL', what: '1 = also run the crew installer (downloads about 1.5 GB)' }],
    detect: (ctx) => fs.existsSync(videoDir(ctx)) && isEnabled(ctx, 'crews-video'), run: video },
  { id: 'autostart', title: 'Start on boot', step: 'autostart', what: 'Mission Control starts when this machine boots (systemd or launchd).',
    env: [{ name: 'MC_INSTALL_SERVICE', what: '1 = install the boot service during "0to1 setup --yes"' }],
    detect: (ctx) => !!installedMode(ctx), run: autostart },
];

export function findService(name) {
  return SERVICES.find((s) => s.id === name || s.aliases?.includes(name)) ?? null;
}

/** Never throws: a broken check counts as "not connected". */
export function serviceConnected(ctx, svc) {
  try { return !!svc.detect(ctx); } catch { return false; }
}

/** True when --yes / --from-env would find a value for this service. */
export function envReady(svc, { inSetup = false } = {}) {
  if (svc.id === 'autostart') return inSetup ? process.env.MC_INSTALL_SERVICE === '1' : true;
  if (svc.id === 'laptop') return envSet('MC_LAPTOP_HOST') || envSet('MC_CFG_LAPTOP_HOST');
  if (svc.id === 'tailscale' || svc.id === 'video') return !inSetup;
  if (svc.id === 'obscura') return envSet('MC_OBSCURA');
  if (svc.id === 'import') return envSet('MC_IMPORT');
  if (svc.id === 'packs') return envSet('MC_PACKS');
  return svc.env.some((e) => e.secret && envSet(e.name));
}
