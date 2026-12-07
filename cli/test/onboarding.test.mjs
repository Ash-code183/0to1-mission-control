// The step engine of `0to1 setup` (15 steps, resume, skip, --only, --status, --plan) and `0to1 connect`.
// Everything runs against a throwaway home and a throwaway HOME. No network, no real service, no proxy.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox, snapshot, tmp, REPO, REAL_HOME } from './helpers.mjs';
import { makeCtx } from '../lib/ctx.mjs';
import setupCmd from '../commands/setup.mjs';
import connectCmd from '../commands/connect.mjs';
import { STEPS, statusReport, planReport, stepStatus, markStep, findStep } from '../commands/lib/steps.mjs';
import { SERVICES, findService, CHEAPTOKENS_LINES } from '../commands/lib/services.mjs';

const realMcHome = path.join(REAL_HOME, '.0to1');
let realBefore;
before(() => { realBefore = snapshot(realMcHome); });

const STEP_IDS = ['machine', 'basics', 'claude', 'autonomy', 'features', 'import', 'search', 'packs', 'cheap-models', 'telegram', 'laptop', 'remote', 'providers', 'autostart', 'finish'];
const OPTIONAL = ['import', 'search', 'packs', 'cheap-models', 'telegram', 'laptop', 'remote', 'providers', 'autostart'];
const REQUIRED = STEP_IDS.filter((id) => !OPTIONAL.includes(id));
const read = (f) => fs.readFileSync(f, 'utf8');
const readJson = (f) => JSON.parse(read(f));
const byId = (report) => Object.fromEntries(report.steps.map((s) => [s.id, s]));

// Fake secret values. Every one must stay out of all output and all JSON.
const SECRETS = {
  CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-fake-onboard-0001', // scrub-allow: fake test value
  TAVILY_API_KEY: 'tvly-fake-onboard-0002', // scrub-allow: fake test value
  EXA_API_KEY: 'exa-fake-onboard-0003',
  CURSOR_API_KEY: 'cur-fake-onboard-0004',
  OPENROUTER_API_KEY: 'or-fake-onboard-0005',
  VENICE_API_KEY: 'ven-paid-fake-onboard-0006',
  MC_NEW_KEY: 'ven-daily-fake-onboard-0007',
  TELEGRAM_BOT_TOKEN: 'tg-fake-onboard-0008-token-value',
};
const noSecrets = (text, what) => { for (const v of Object.values(SECRETS)) assert.ok(!String(text).includes(v), `${what} holds a secret value`); };

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

/** Fake modules for the services that `connect` routes to. Each one records how it was called. */
function addServiceModules(app) {
  const mod = (id, manifest, files) => {
    write(path.join(app, 'modules', id, 'module.json'), JSON.stringify({ id, title: id, description: `Fake ${id}.`, default: false, order: 50, ...manifest }));
    for (const [rel, body] of Object.entries(files)) write(path.join(app, 'modules', id, rel), body);
  };
  const LOG = `import fs from 'node:fs'; import path from 'node:path';\nconst rec = (ctx, what) => { fs.mkdirSync(ctx.paths.state, { recursive: true }); fs.appendFileSync(path.join(ctx.paths.state, 'fake-calls.log'), JSON.stringify(what) + '\\n'); };\n`;
  mod('private', { commands: ['cli.mjs', 'cli-keys.mjs'], setup: 'setup.mjs' }, {
    'setup.mjs': `${LOG}export async function setup(ctx) { rec(ctx, { hook: 'private' }); }\n`,
    'cli.mjs': `${LOG}export default { name: 'private', async run(argv, ctx) { rec(ctx, { cmd: 'private', argv }); return 0; } };\n`,
    'cli-keys.mjs': `${LOG}export default { name: 'keys', async run(argv, ctx) {
      const key = await ctx.ask('key', { secret: true, env: 'MC_NEW_KEY', required: true });
      const daily = argv.includes('--daily');
      rec(ctx, { cmd: 'keys', argv, paidFromVeniceEnv: !daily && key === process.env.VENICE_API_KEY });
      ctx.secrets.set('models', daily ? 'VENICE_DAILY_1' : 'VENICE_API_KEY', key);
      return 0; } };\n`,
  });
  mod('telegram', { setup: 'setup.mjs', requires: { secrets: [{ name: 'TELEGRAM_BOT_TOKEN', scope: 'tools', required: true }] }, config: [{ key: 'telegram.ownerId', required: true }, { key: 'telegram.groupId', required: true }] }, {
    'setup.mjs': `${LOG}export async function setup(ctx) {
      rec(ctx, { hook: 'telegram' });
      if (!ctx.secrets.has('TELEGRAM_BOT_TOKEN')) { const t = await ctx.ask('Telegram bot token', { secret: true, env: 'TELEGRAM_BOT_TOKEN' }); if (t) ctx.secrets.set('tools', 'TELEGRAM_BOT_TOKEN', t); }
      for (const [key, env] of [['telegram.ownerId', 'MC_TELEGRAM_OWNER_ID'], ['telegram.groupId', 'MC_TELEGRAM_GROUP_ID']]) { if (!ctx.get(key)) { const v = await ctx.ask(key, { env }); if (v) ctx.set(key, v); } } }\n`,
  });
  mod('bridge', { commands: ['cli.mjs'] }, {
    'cli.mjs': `${LOG}export default { name: 'bridge', async run(argv, ctx) { rec(ctx, { cmd: 'bridge', argv }); const h = await ctx.ask('host', { env: 'MC_LAPTOP_HOST' }); if (h) ctx.set('laptop.host', h); return h ? 0 : 1; } };\n`,
  });
  mod('router', { commands: ['cli.mjs'] }, {
    'cli.mjs': `${LOG}export default { name: 'providers', async run(argv, ctx) {
      rec(ctx, { cmd: 'providers', argv });
      const key = await ctx.ask('key', { secret: true, env: 'OPENROUTER_API_KEY', required: true });
      ctx.secrets.set('models', 'OPENROUTER_API_KEY', key);
      fs.writeFileSync(path.join(ctx.paths.root, 'providers.json'), JSON.stringify({ providers: { openrouter: { base_url: argv[argv.indexOf('--base-url') + 1] } } }));
      return 0; } };\n`,
  });
  mod('crews-video', { setup: 'setup.mjs' }, {
    'setup.mjs': `${LOG}export async function setup(ctx) { rec(ctx, { hook: 'crews-video' }); fs.mkdirSync(path.join(ctx.paths.root, 'crews', 'video'), { recursive: true }); }\n`,
  });
}
const fakeCalls = (home) => {
  const f = path.join(home, 'state', 'fake-calls.log');
  return fs.existsSync(f) ? read(f).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

// ── the step list is a contract ───────────────────────────────────────────────
test('steps: 15 steps in the order and with the ids of the onboarding spec', () => {
  assert.deepEqual(STEPS.map((s) => s.id), STEP_IDS);
  assert.deepEqual(STEPS.filter((s) => !s.required).map((s) => s.id), OPTIONAL);
  for (const s of STEPS.filter((x) => !x.required)) {
    assert.ok(s.value && s.cost && s.explain?.length, `optional step ${s.id} has a value line, a cost line and an explanation`);
    assert.match(s.cost, /^Cost: /);
  }
  assert.equal(findStep('7').id, 'search');
  assert.equal(findStep('cheap-models').id, 'cheap-models');
  assert.equal(findStep('16'), null);
  assert.equal(findStep('nope'), null);
  assert.deepEqual(SERVICES.map((s) => s.id), ['claude', 'import', 'packs', 'tavily', 'exa', 'venice', 'telegram', 'laptop', 'tailscale', 'openrouter', 'cursor', 'obscura', 'video', 'autostart']);
  assert.equal(findService('cheaptokens').id, 'venice');
  assert.equal(findService('nope'), null);
});

test('CheapTokens text: daily expiry at 00:00 UTC, growing discount, no refunds, where to buy; neutral wording', () => {
  const text = CHEAPTOKENS_LINES.join('\n');
  assert.ok(CHEAPTOKENS_LINES.length <= 4);
  for (const re of [/cheaptokens\.ai/, /00:00 UTC/, /balance goes to zero/, /90% off from 23:00 UTC/, /No subscription/, /No refunds/, /sell out/, /cheaptokens\.ai\/buy/, /card or USDC/, /Reserve/]) assert.match(text, re);
  assert.doesNotMatch(text, /best|recommend|great|amazing/i);
});

test('help: connect is a built-in command; its help names every service and env variable, and creates nothing', () => {
  const sb = sandbox();
  assert.match(sb.run(['help']).out, /^  connect\s+Set up one integration/m);
  const h = sb.run(['connect', '--help']);
  assert.equal(h.code, 0);
  for (const word of ['--skip', '--from-env', 'cheaptokens', 'TAVILY_API_KEY', 'EXA_API_KEY', 'TELEGRAM_BOT_TOKEN', 'VENICE_API_KEY', 'MC_NEW_KEY', 'OPENROUTER_API_KEY', 'CURSOR_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'Never from the command line']) assert.ok(h.out.includes(word), `connect --help mentions ${word}`);
  const s = sb.run(['setup', '--help']);
  for (const word of ['--only <step>', '--status', '--plan --json', 'cheap-models', 's = skip for now']) assert.ok(s.out.includes(word), `setup --help mentions ${word}`);
  assert.equal(sb.run(['connect']).code, 0);
  assert.equal(fs.existsSync(sb.home), false, 'help and the list create nothing');
});

// ── --status and --plan: read-only reports ────────────────────────────────────
test('setup --status / --plan on a machine with no install: valid JSON, nothing created', () => {
  const sb = sandbox();
  const st = sb.run(['setup', '--status', '--json']);
  assert.equal(st.code, 0, st.all);
  const rep = JSON.parse(st.out);
  assert.deepEqual(rep.steps.map((s) => s.id), STEP_IDS);
  assert.equal(rep.complete, false);
  assert.equal(byId(rep).machine.status, 'pending');
  const plan = sb.run(['setup', '--plan', '--json']);
  assert.equal(plan.code, 0, plan.all);
  assert.equal(JSON.parse(plan.out).steps.length, 15);
  assert.equal(fs.existsSync(sb.home), false, '--status and --plan create nothing');
  assert.match(sb.run(['setup', '--status']).out, /Check this machine\s+to do\s+0to1 setup --only machine/);
});

test('setup --yes with no optional values: required steps done, optional steps skipped, never a failure', async (t) => {
  const sb = sandbox();
  addServiceModules(sb.app);
  const r = sb.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: sb.engine, MC_LINK_CLAUDE: '0', CLAUDE_CODE_OAUTH_TOKEN: SECRETS.CLAUDE_CODE_OAUTH_TOKEN } });
  assert.equal(r.code, 0, r.all);

  await t.test('numbered headers for all 15 steps', () => {
    for (let n = 1; n <= 15; n++) assert.match(r.out, new RegExp(`Step ${n} of 15 · `), `header of step ${n}`);
    assert.match(r.out, /Step 9 of 15 · Private and cheap models \(optional\) · skipped\. Finish it later: 0to1 connect cheaptokens/);
    assert.match(r.out, /Your checklist/);
    assert.match(r.out, /Your first chat/);
    assert.match(r.out, /Your first task/);
    assert.doesNotMatch(r.all, /octomux/i, 'brand rule'); // engine-internal: brand-rule check
  });

  await t.test('state file: { steps: { id: { status, at } } }', () => {
    const state = readJson(path.join(sb.home, 'state', 'setup.json'));
    assert.deepEqual(Object.keys(state.steps).sort(), [...STEP_IDS].sort());
    for (const id of REQUIRED) assert.equal(state.steps[id].status, 'done', id);
    for (const id of OPTIONAL) assert.equal(state.steps[id].status, 'skipped', id);
    for (const s of Object.values(state.steps)) assert.match(s.at, /^\d{4}-\d\d-\d\dT/);
  });

  await t.test('--status --json shape', () => {
    const rep = JSON.parse(sb.run(['setup', '--status', '--json']).out);
    assert.deepEqual(Object.keys(rep).sort(), ['complete', 'counts', 'home', 'steps']);
    assert.equal(rep.home, sb.home);
    assert.equal(rep.complete, true);
    assert.deepEqual(rep.counts, { done: 6, skipped: 9, pending: 0, 'not-needed': 0 });
    for (const s of rep.steps) {
      assert.deepEqual(Object.keys(s).sort(), ['at', 'command', 'commands', 'id', 'n', 'required', 'status', 'title']);
      assert.equal(s.n, STEP_IDS.indexOf(s.id) + 1);
      assert.equal(s.status, s.required ? 'done' : 'skipped', s.id);
      assert.equal(s.command, s.commands[0]);
      assert.match(s.command, /^0to1 (connect|setup --only) /);
    }
    const by = byId(rep);
    assert.deepEqual(by.search.commands, ['0to1 connect tavily', '0to1 connect exa', '0to1 connect obscura']);
    assert.deepEqual(by['cheap-models'].commands, ['0to1 connect cheaptokens', '0to1 connect venice']);
    assert.deepEqual(by.laptop.commands, ['0to1 connect laptop'], 'tailscale helps the laptop step but does not finish it');
    assert.equal(by.basics.command, '0to1 setup --only basics');
  });

  await t.test('--plan --json shape: needs name secrets, settings and programs; changes nothing', () => {
    const before = snapshot(sb.home);
    const r2 = sb.run(['setup', '--plan', '--json']);
    assert.equal(r2.code, 0, r2.all);
    const plan = JSON.parse(r2.out);
    assert.equal(snapshot(sb.home), before, '--plan changes nothing');
    assert.deepEqual(Object.keys(plan).sort(), ['complete', 'home', 'machine', 'secretRule', 'steps', 'total', 'unattended', 'version']);
    assert.equal(plan.version, 1);
    assert.equal(plan.total, 15);
    assert.equal(plan.machine, 'server');
    assert.equal(plan.unattended, '0to1 setup --yes');
    assert.match(plan.secretRule, /never go on the command line/);
    assert.deepEqual(plan.steps.map((s) => s.id), STEP_IDS);
    for (const s of plan.steps) {
      assert.deepEqual(Object.keys(s).sort(), ['at', 'command', 'commands', 'cost', 'done', 'id', 'n', 'needs', 'required', 'services', 'status', 'title', 'value']);
      assert.deepEqual(Object.keys(s.needs).sort(), ['bins', 'config', 'secrets']);
      assert.equal(s.done, s.status === 'done');
      for (const x of s.needs.secrets) assert.deepEqual(Object.keys(x).sort(), ['env', 'name', 'present', 'required', 'scope', 'what']);
      for (const x of s.needs.config) assert.deepEqual(Object.keys(x).sort(), ['env', 'key', 'required', 'set']);
      for (const x of s.needs.bins) assert.deepEqual(Object.keys(x).sort(), ['name', 'present', 'required']);
    }
    const by = byId(plan);
    assert.deepEqual(by.search.needs.secrets.map((x) => [x.name, x.scope, x.env, x.present]), [['TAVILY_API_KEY', 'tools', 'TAVILY_API_KEY', false], ['EXA_API_KEY', 'tools', 'EXA_API_KEY', false]]);
    assert.deepEqual(by['cheap-models'].needs.secrets.map((x) => x.env), ['MC_NEW_KEY', 'VENICE_API_KEY']);
    assert.deepEqual(by.telegram.needs.config.map((x) => x.env), ['MC_TELEGRAM_OWNER_ID', 'MC_TELEGRAM_GROUP_ID']);
    assert.deepEqual(by.providers.needs.secrets.map((x) => x.name), ['OPENROUTER_API_KEY', 'CURSOR_API_KEY']);
    assert.equal(by.claude.needs.secrets[0].present, true);
    assert.equal(by.basics.needs.config.find((x) => x.key === 'server.port').set, true);
    assert.ok(by.machine.needs.bins.find((x) => x.name === 'tmux').present);
    assert.match(by.search.value, /search the web/);
    assert.deepEqual(by.search.services, ['tavily', 'exa', 'obscura']);
  });

  await t.test('re-run resumes: done steps in one line, skipped steps stay skipped, still exit 0', () => {
    const again = sb.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: sb.engine } });
    assert.equal(again.code, 0, again.all);
    for (const [n, title] of [[1, 'Check this machine'], [2, 'Basic settings'], [3, 'Claude account'], [4, 'Agent autonomy'], [5, 'Features']]) {
      assert.match(again.out, new RegExp(`✓ Step ${n} of 15 · ${title} · done`));
    }
    assert.doesNotMatch(again.out, /git: \/|tmux: \//, 'a done machine step does not list every program again');
    assert.match(again.out, /Step 7 of 15 · Web search and browsing \(optional\) · skipped/);
    const rep = JSON.parse(sb.run(['setup', '--status', '--json']).out);
    assert.deepEqual(rep.counts, { done: 6, skipped: 9, pending: 0, 'not-needed': 0 });
  });

  await t.test('a value on a later unattended run finishes its step', () => {
    const again = sb.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: sb.engine, EXA_API_KEY: SECRETS.EXA_API_KEY } });
    assert.equal(again.code, 0, again.all);
    assert.match(read(path.join(sb.home, 'secrets', 'tools.env')), /^EXA_API_KEY=/m);
    assert.equal(byId(JSON.parse(sb.run(['setup', '--status', '--json']).out)).search.status, 'done');
    noSecrets(again.all, 'setup output');
  });
});

test('setup --only: runs one step; unknown step is refused; an option that could hold a secret is not echoed', () => {
  const sb = sandbox();
  assert.equal(sb.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: sb.engine, MC_LINK_CLAUDE: '0' } }).code, 0);
  const cfgBefore = readJson(path.join(sb.home, 'config.json'));
  const one = sb.run(['setup', '--only', 'basics', '--yes'], { env: { MC_OWNER_NAME: 'New Name' } });
  assert.equal(one.code, 0, one.all);
  assert.match(one.out, /Step 2 of 15 · Basic settings/);
  assert.doesNotMatch(one.out, /Step 1 of 15|Step 3 of 15|Step 15 of 15/);
  assert.equal(readJson(path.join(sb.home, 'config.json')).owner.name, 'New Name');
  assert.deepEqual(readJson(path.join(sb.home, 'config.json')).modules, cfgBefore.modules);

  const byNumber = sb.run(['setup', '--only', '13', '--yes'], { env: { CURSOR_API_KEY: SECRETS.CURSOR_API_KEY } });
  assert.equal(byNumber.code, 0, byNumber.all);
  assert.match(byNumber.out, /Step 13 of 15 · More models/);
  assert.match(read(path.join(sb.home, 'secrets', 'core.env')), /^CURSOR_API_KEY=/m);
  assert.equal(readJson(path.join(sb.home, 'state', 'setup.json')).steps.providers.status, 'done');
  noSecrets(byNumber.all, '--only output');

  const bad = sb.run(['setup', '--only', 'nope']);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /Unknown step\. Steps: machine, basics/);
  const leak = sb.run(['setup', `--token=${SECRETS.TAVILY_API_KEY}`]);
  assert.equal(leak.code, 2);
  noSecrets(leak.all, 'the error for an unknown option');
});

test('an install from before the step engine: required steps count as done', () => {
  const ctx = makeCtx({ home: tmp() });
  const old = { basicDone: true, completedAt: '2026-01-01T00:00:00.000Z', seenModules: ['core'] };
  for (const id of ['machine', 'basics', 'features', 'finish']) assert.deepEqual(stepStatus(ctx, old, findStep(id)), { status: 'done', at: old.completedAt });
  assert.equal(stepStatus(ctx, old, findStep('search')).status, 'pending');
  const state = {};
  const first = markStep(state, 'search', 'skipped');
  assert.equal(markStep(state, 'search', 'skipped'), first, 'the time changes only when the status changes');
  assert.equal(stepStatus(ctx, state, findStep('search')).status, 'skipped');
  ctx.secrets.set('tools', 'TAVILY_API_KEY', 'x-fake-value');
  assert.equal(stepStatus(ctx, state, findStep('search')).status, 'done', 'a key stored by any command finishes the step');
  assert.equal(statusReport(ctx, state).steps.length, 15);
  assert.equal(planReport(ctx, state).steps.find((x) => x.id === 'search').needs.secrets[0].present, true);
});

// ── connect: routing through the CLI, with fake modules ───────────────────────
test('connect: list, --skip, refusals, and --from-env routing to each module', async (t) => {
  const sb = sandbox({ tools: true });
  addServiceModules(sb.app);
  assert.equal(sb.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: sb.engine, MC_LINK_CLAUDE: '0' } }).code, 0);
  const state = () => readJson(path.join(sb.home, 'state', 'setup.json'));
  const status = () => byId(JSON.parse(sb.run(['setup', '--status', '--json']).out));
  const list = () => Object.fromEntries(JSON.parse(sb.run(['connect', '--json']).out).services.map((s) => [s.id, s]));

  await t.test('list: every service with a status; --json shape', () => {
    const text = sb.run(['connect']);
    assert.equal(text.code, 0, text.all);
    for (const id of ['claude', 'import', 'packs', 'tavily', 'exa', 'venice (cheaptokens)', 'telegram', 'laptop', 'tailscale', 'openrouter', 'cursor', 'obscura', 'video', 'autostart']) assert.ok(text.out.includes(`\n${id} `), `list has ${id}`);
    const l = list();
    assert.deepEqual(Object.keys(l.venice).sort(), ['aliases', 'command', 'env', 'id', 'status', 'step', 'title', 'what']);
    assert.deepEqual(l.venice.aliases, ['cheaptokens']);
    assert.deepEqual(l.venice.env.map((e) => [e.name, e.secret]), [['MC_NEW_KEY', true], ['VENICE_API_KEY', true]]);
    assert.equal(l.tavily.status, 'not set up');
    assert.equal(l.video.step, null);
    for (const [id, names] of Object.entries({ tavily: ['TAVILY_API_KEY'], exa: ['EXA_API_KEY'], telegram: ['TELEGRAM_BOT_TOKEN'], openrouter: ['OPENROUTER_API_KEY'], cursor: ['CURSOR_API_KEY'], claude: ['CLAUDE_CODE_OAUTH_TOKEN'] })) {
      assert.deepEqual(l[id].env.filter((e) => e.secret).map((e) => e.name), names, `documented secret env of ${id}`);
    }
  });

  await t.test('a secret on the command line is refused and never printed back', () => {
    const a = sb.run(['connect', 'tavily', SECRETS.TAVILY_API_KEY]);
    assert.equal(a.code, 2);
    assert.match(a.err, /Secrets never go on the command line/);
    const b = sb.run(['connect', 'tavily', `--key=${SECRETS.TAVILY_API_KEY}`]);
    assert.equal(b.code, 2);
    const c = sb.run(['connect', SECRETS.TAVILY_API_KEY]);
    assert.equal(c.code, 2);
    assert.match(c.err, /Unknown service\. Services: claude, import, packs, tavily/);
    noSecrets(a.all + b.all + c.all, 'a refusal');
    assert.doesNotMatch(read(path.join(sb.home, 'secrets', 'tools.env')), /TAVILY_API_KEY/);
  });

  await t.test('--from-env with no value: exit 1, names the variable, changes nothing', () => {
    const r = sb.run(['connect', 'tavily', '--from-env']);
    assert.equal(r.code, 1);
    assert.match(r.all, /Set TAVILY_API_KEY in the environment/);
    assert.equal(state().steps.search.status, 'skipped');
  });

  await t.test('tavily → tools secret + MCP registration; step "search" done', () => {
    const r = sb.run(['connect', 'tavily', '--from-env'], { env: { TAVILY_API_KEY: SECRETS.TAVILY_API_KEY } });
    assert.equal(r.code, 0, r.all);
    assert.match(read(path.join(sb.home, 'secrets', 'tools.env')), /^TAVILY_API_KEY=/m);
    assert.ok(sb.calls().some((a) => a[0] === 'mcp' && a[1] === 'add' && a[4] === 'tavily'), 'the tools module registered the MCP server');
    assert.doesNotMatch(JSON.stringify(sb.calls()), new RegExp(SECRETS.TAVILY_API_KEY), 'the key never reaches the claude command line');
    assert.equal(status().search.status, 'done');
    assert.equal(list().tavily.status, 'connected');
    noSecrets(r.all, 'connect output');
  });

  await t.test('--skip records the service; a step with two services is skipped only when both are', () => {
    assert.equal(sb.run(['connect', 'openrouter', '--skip']).code, 0);
    assert.equal(list().openrouter.status, 'skipped');
    assert.equal(sb.run(['connect', 'cursor', '--skip']).code, 0);
    assert.equal(state().steps.providers.status, 'skipped');
    assert.equal(sb.run(['connect', 'exa', '--skip']).code, 0);
    assert.equal(status().search.status, 'done', 'skip never undoes a done step');
    assert.equal(sb.run(['connect', 'autostart', '--skip']).code, 0);
    assert.equal(state().steps.autostart.status, 'skipped');
    assert.equal(fs.existsSync(path.join(sb.userHome, '.config', 'systemd')), false, 'no service was installed');
  });

  await t.test('venice / cheaptokens → daily key through "keys add --daily"; --no-start keeps the proxy down', () => {
    const r = sb.run(['connect', 'cheaptokens', '--from-env', '--no-start'], { env: { MC_NEW_KEY: SECRETS.MC_NEW_KEY } });
    assert.equal(r.code, 0, r.all);
    const calls = fakeCalls(sb.home);
    assert.deepEqual(calls.filter((c) => c.cmd === 'keys').map((c) => c.argv), [['add', '--daily', '--no-restart']]);
    assert.ok(calls.some((c) => c.hook === 'private'), 'the private module was set up first');
    assert.equal(calls.filter((c) => c.cmd === 'private').length, 0, '--no-start: no "private up"');
    assert.match(read(path.join(sb.home, 'secrets', 'models.env')), /^VENICE_DAILY_1=/m);
    assert.ok(readJson(path.join(sb.home, 'config.json')).modules.enabled.includes('private'));
    assert.equal(status()['cheap-models'].status, 'done');
    noSecrets(r.all, 'connect venice output');
  });

  await t.test('venice → paid key from VENICE_API_KEY through "keys add", then "private up"', () => {
    const r = sb.run(['connect', 'venice', '--from-env'], { env: { VENICE_API_KEY: SECRETS.VENICE_API_KEY } });
    assert.equal(r.code, 0, r.all);
    const calls = fakeCalls(sb.home);
    const paid = calls.filter((c) => c.cmd === 'keys').at(-1);
    assert.deepEqual(paid.argv, ['add', '--no-restart']);
    assert.equal(paid.paidFromVeniceEnv, true);
    assert.deepEqual(calls.filter((c) => c.cmd === 'private').map((c) => c.argv), [['up']]);
    assert.match(read(path.join(sb.home, 'secrets', 'models.env')), /^VENICE_API_KEY=/m);
    noSecrets(r.all, 'connect venice output');
  });

  await t.test('telegram → module setup; incomplete values leave it off; complete values finish the step', () => {
    const half = sb.run(['connect', 'telegram', '--from-env'], { env: { TELEGRAM_BOT_TOKEN: SECRETS.TELEGRAM_BOT_TOKEN } });
    assert.equal(half.code, 1);
    assert.match(half.all, /still missing: your user ID, the group ID/);
    assert.ok(!readJson(path.join(sb.home, 'config.json')).modules.enabled.includes('telegram'), 'an unfinished connect does not leave the module on');
    const full = sb.run(['connect', 'telegram', '--from-env'], { env: { MC_TELEGRAM_OWNER_ID: '12345678', MC_CFG_TELEGRAM_GROUPID: '-1001234567' } });
    assert.equal(full.code, 0, full.all);
    const cfg = readJson(path.join(sb.home, 'config.json'));
    assert.equal(cfg.telegram.ownerId, '12345678');
    assert.equal(cfg.telegram.groupId, '-1001234567');
    assert.ok(cfg.modules.enabled.includes('telegram'));
    assert.equal(status().telegram.status, 'done');
    noSecrets(half.all + full.all, 'connect telegram output');
  });

  await t.test('laptop → bridge pair', () => {
    assert.equal(sb.run(['connect', 'laptop', '--from-env']).code, 1);
    const r = sb.run(['connect', 'laptop', '--from-env'], { env: { MC_LAPTOP_HOST: 'my-laptop' } });
    assert.equal(r.code, 0, r.all);
    assert.deepEqual(fakeCalls(sb.home).filter((c) => c.cmd === 'bridge').map((c) => c.argv), [['pair']]);
    assert.equal(readJson(path.join(sb.home, 'config.json')).laptop.host, 'my-laptop');
    assert.equal(status().laptop.status, 'done');
  });

  await t.test('openrouter → "providers add openrouter"; cursor → core secret', () => {
    const r = sb.run(['connect', 'openrouter', '--from-env'], { env: { OPENROUTER_API_KEY: SECRETS.OPENROUTER_API_KEY } });
    assert.equal(r.code, 0, r.all);
    const call = fakeCalls(sb.home).find((c) => c.cmd === 'providers');
    assert.deepEqual(call.argv.slice(0, 4), ['add', 'openrouter', '--base-url', 'https://openrouter.ai/api']);
    assert.doesNotMatch(JSON.stringify(call), new RegExp(SECRETS.OPENROUTER_API_KEY), 'the key is not an argument');
    assert.match(read(path.join(sb.home, 'secrets', 'models.env')), /^OPENROUTER_API_KEY=/m);
    assert.equal(status().providers.status, 'done');
    const c = sb.run(['connect', 'cursor', '--from-env'], { env: { CURSOR_API_KEY: SECRETS.CURSOR_API_KEY } });
    assert.equal(c.code, 0, c.all);
    assert.match(read(path.join(sb.home, 'secrets', 'core.env')), /^CURSOR_API_KEY=/m);
    noSecrets(r.all + c.all, 'connect output');
  });

  await t.test('claude → core secret from CLAUDE_CODE_OAUTH_TOKEN; step "claude" done', () => {
    assert.equal(status().claude.status, 'pending');
    assert.equal(sb.run(['connect', 'claude', '--from-env']).code, 1);
    const r = sb.run(['connect', 'claude', '--from-env'], { env: { CLAUDE_CODE_OAUTH_TOKEN: SECRETS.CLAUDE_CODE_OAUTH_TOKEN } });
    assert.equal(r.code, 0, r.all);
    assert.match(read(path.join(sb.home, 'secrets', 'core.env')), /^CLAUDE_CODE_OAUTH_TOKEN=/m);
    assert.equal(status().claude.status, 'done');
    noSecrets(r.all, 'connect claude output');
  });

  await t.test('video → crew setup hook', () => {
    const r = sb.run(['connect', 'video', '--from-env']);
    assert.equal(r.code, 0, r.all);
    assert.ok(fakeCalls(sb.home).some((c) => c.hook === 'crews-video'));
    assert.equal(list().video.status, 'connected');
  });

  await t.test('no secret value in any report or state file', () => {
    const reports = [sb.run(['setup', '--status', '--json']), sb.run(['setup', '--status']), sb.run(['setup', '--plan', '--json']), sb.run(['connect', '--json']), sb.run(['connect']), sb.run(['doctor', '--json'])];
    for (const r of reports) noSecrets(r.all, 'a report');
    for (const f of ['config.json', 'state/setup.json', 'state/fake-calls.log', 'providers.json']) noSecrets(read(path.join(sb.home, f)), f);
    const plan = JSON.parse(reports[2].out);
    assert.ok(byId(plan).search.needs.secrets.every((s) => typeof s.present === 'boolean'));
    assert.equal(byId(plan).search.needs.secrets[0].present, true);
  });
});

// ── the interactive flow, in this process, with scripted answers ──────────────
/** A ctx on a throwaway home whose prompts answer from `script`. Records every question. */
function scriptedCtx(sb, script, { interactive = true } = {}) {
  const ctx = makeCtx({ home: sb.home });
  const asked = [];
  const pick = (label, fallback) => {
    for (const [re, answer] of script) {
      if (!re.test(label)) continue;
      if (Array.isArray(answer)) { if (answer.length) return answer.shift(); continue; }
      return answer;
    }
    return fallback;
  };
  Object.assign(ctx, {
    app: sb.app,
    isInteractive: () => interactive,
    ask: async (label, opts = {}) => {
      asked.push({ label, secret: !!opts.secret });
      const v = interactive ? pick(label, undefined) : undefined;
      return v ?? (opts.env && process.env[opts.env]) ?? (opts.secret ? '' : opts.default ?? '');
    },
    confirm: async (label, def) => { asked.push({ label, confirm: true }); return interactive ? pick(label, def) : def; },
    which: (bin) => (['claude', 'tmux', 'git', 'npx', 'node'].includes(bin) ? `/fake/bin/${bin}` : null),
    sh: (cmd, args = []) => (cmd === 'claude' && args[0] === '--version' ? { code: 0, stdout: '9.9.9 (Claude Code)\n', stderr: '' } : { code: 1, stdout: '', stderr: 'not available in tests' }),
  });
  return { ctx, asked };
}

/** Run a command in this process and capture what it prints. */
async function capture(fn) {
  const lines = [];
  const orig = { log: console.log, error: console.error };
  console.log = (...a) => lines.push(a.join(' '));
  console.error = (...a) => lines.push(a.join(' '));
  try { return { code: await fn(), out: lines.join('\n') }; } finally { Object.assign(console, orig); }
}

/** Set process env for one test and put it back after. */
function withProcessEnv(t, vars) {
  const old = {};
  for (const [k, v] of Object.entries(vars)) { old[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  t.after(() => { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
}

const CLEAN_ENV = { MC_NONINTERACTIVE: undefined, MC_MODULES: undefined, MC_INSTALL_SERVICE: undefined, MC_NEW_KEY: undefined, VENICE_API_KEY: undefined, TAVILY_API_KEY: undefined, EXA_API_KEY: undefined, CURSOR_API_KEY: undefined, OPENROUTER_API_KEY: undefined, TELEGRAM_BOT_TOKEN: undefined, CLAUDE_CODE_OAUTH_TOKEN: undefined, MC_ENGINE_BIN: undefined, MC_AUTONOMOUS: undefined, MC_OWNER_NAME: undefined, MC_BIND: undefined, MC_PORT: undefined, MC_TIMEZONE: undefined, CLAUDE_CONFIG_DIR: undefined, NO_COLOR: '1' };

test('interactive setup: Enter / s / ? per optional step, then resume, --reconfigure and --only', async (t) => {
  const sb = sandbox();
  addServiceModules(sb.app);
  withProcessEnv(t, { ...CLEAN_ENV, HOME: sb.userHome, MC_HOME: sb.home, MC_MACHINE: 'server', MC_LINK_CLAUDE: '0' });
  const installs = [];
  const deps = { installService: async () => { installs.push('install'); return 0; } };
  const state = () => readJson(path.join(sb.home, 'state', 'setup.json'));

  // step choices in order (a server): import = s, search = Enter, packs = s, cheap-models = s,
  // telegram = ? then s, laptop = s, remote = s, providers = Enter, autostart = Enter
  const first = scriptedCtx(sb, [
    [/Enter = set up now/, ['s', '', 's', 's', '?', 's', 's', 's', '', '']],
    [/Install Obscura now/, false],   // never download in a unit test
    [/laptop or a server/, 'server'],
    [/Your name/, 'Ada'],
    [/Claude token/, SECRETS.CLAUDE_CODE_OAUTH_TOKEN],
    [/TAVILY_API_KEY/, SECRETS.TAVILY_API_KEY],
    [/Add an OpenRouter key now/, false],
    [/CURSOR_API_KEY/, SECRETS.CURSOR_API_KEY],
  ]);
  const run1 = await capture(() => setupCmd.run(['--engine-bin', sb.engine], first.ctx, deps));

  await t.test('first run: every step has a header; optional steps show value and cost before the choice', () => {
    assert.equal(run1.code, 0, run1.out);
    for (let n = 1; n <= 15; n++) assert.match(run1.out, new RegExp(`Step ${n} of 15 · `));
    assert.match(run1.out, /Step 7 of 15 · Web search and browsing \(optional\)\n {2}Agents can search the web.*\n {2}Cost: /);
    assert.match(run1.out, /Step 9 of 15 · Private and cheap models \(optional\)\n.*\n.*cheaptokens\.ai.*00:00 UTC/);
    assert.equal(first.asked.filter((a) => /Enter = set up now · s = skip for now · \? = what is this/.test(a.label)).length, 10, 'nine steps, and "?" asks once more');
    assert.match(run1.out, /You make a bot with @BotFather/, '"?" prints the explanation');
    assert.match(run1.out, /Skipped for now\. Finish it later: 0to1 connect telegram/);
    assert.match(run1.out, /Skipped for now\. Finish it later: 0to1 connect cheaptokens/);
    assert.match(run1.out, /docs\/SECURITY\.md/, 'the autonomy step links the security doc');
    noSecrets(run1.out, 'interactive setup output');
  });

  await t.test('first run: state, stored values, hidden prompts, boot service through the injected installer only', () => {
    const st = state().steps;
    for (const id of REQUIRED) assert.equal(st[id].status, 'done', id);
    assert.deepEqual(OPTIONAL.map((id) => st[id].status), ['skipped', 'done', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped', 'done', 'done']);
    assert.deepEqual(installs, ['install']);
    const cfg = readJson(path.join(sb.home, 'config.json'));
    assert.equal(cfg.owner.name, 'Ada');
    assert.equal(cfg.machine.kind, 'server');
    assert.equal(cfg.agents.autonomous, true);
    assert.ok(!cfg.modules.enabled.includes('telegram') && !cfg.modules.enabled.includes('bridge'), 'skipped steps turn nothing on');
    assert.match(read(path.join(sb.home, 'secrets', 'tools.env')), /^TAVILY_API_KEY=/m);
    assert.match(read(path.join(sb.home, 'secrets', 'core.env')), /^CURSOR_API_KEY=/m);
    for (const a of first.asked.filter((x) => /TOKEN|_KEY|token \(hidden\)/.test(x.label))) assert.equal(a.secret, true, `"${a.label}" is a hidden prompt`);
    assert.ok(!first.asked.some((a) => /Telegram bot token|^host$/.test(a.label)), 'a skipped step asks nothing');
    assert.ok(!first.asked.some((a) => /Turn on telegram|Turn on bridge/.test(a.label)), 'features does not ask about modules that have their own step');
  });

  await t.test('second run resumes: done steps in one line; only the skipped steps are offered again', async () => {
    const second = scriptedCtx(sb, [[/Enter = set up now/, ['s', 's', 's', 's', 's', 's']]]);
    const run2 = await capture(() => setupCmd.run(['--engine-bin', sb.engine], second.ctx, deps));
    assert.equal(run2.code, 0, run2.out);
    for (const [n, title] of [[2, 'Basic settings'], [3, 'Claude account'], [4, 'Agent autonomy'], [5, 'Features'], [7, 'Web search and browsing \\(optional\\)'], [13, 'More models \\(optional\\)'], [14, 'Start on boot \\(optional\\)']]) {
      assert.match(run2.out, new RegExp(`✓ Step ${n} of 15 · ${title} · done`));
    }
    assert.deepEqual(second.asked.map((a) => a.label.trim()), Array(6).fill('Enter = set up now · s = skip for now · ? = what is this'), 'nothing else is asked');
    assert.deepEqual(installs, ['install'], 'the boot service is not installed twice');
    assert.deepEqual(OPTIONAL.map((id) => state().steps[id].status), ['skipped', 'done', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped', 'done', 'done']);
  });

  await t.test('a skipped step can be finished on a later run: Enter sets it up', async () => {
    const third = scriptedCtx(sb, [
      [/Enter = set up now/, ['s', 's', 's', '', 's', 's']],   // import, packs, cheap-models, telegram = Enter, laptop, remote
      [/Telegram bot token/, SECRETS.TELEGRAM_BOT_TOKEN], [/telegram\.ownerId/, '12345678'], [/telegram\.groupId/, '-1001234567'],
      [/Send a test message/, true],
    ]);
    const sent = [];
    const run3 = await capture(() => setupCmd.run(['--engine-bin', sb.engine], third.ctx, { ...deps, sendTelegram: async (_ctx, args) => { sent.push(args); return { ok: true }; } }));
    assert.equal(run3.code, 0, run3.out);
    assert.equal(state().steps.telegram.status, 'done');
    assert.ok(readJson(path.join(sb.home, 'config.json')).modules.enabled.includes('telegram'));
    assert.equal(sent.length, 1, 'one test message after the user said yes');
    assert.equal(sent[0].chatId, '-1001234567');
    assert.equal(fakeCalls(sb.home).filter((c) => c.hook === 'telegram').length, 1, 'the module hook does not run a second time in the last step');
    noSecrets(run3.out, 'interactive setup output');
  });

  await t.test('--reconfigure asks the basics again; --only runs one step', async () => {
    const again = scriptedCtx(sb, [[/Enter = set up now/, Array(9).fill('s')], [/Your name/, 'Grace']]);
    const run4 = await capture(() => setupCmd.run(['--reconfigure', '--engine-bin', sb.engine], again.ctx, deps));
    assert.equal(run4.code, 0, run4.out);
    assert.ok(again.asked.some((a) => /Your name/.test(a.label)));
    assert.equal(readJson(path.join(sb.home, 'config.json')).owner.name, 'Grace');
    assert.equal(state().steps.search.status, 'done', 's on a done step keeps it done');

    const only = scriptedCtx(sb, [[/Enter = set up now/, ['']], [/EXA_API_KEY/, SECRETS.EXA_API_KEY], [/Install Obscura now/, false]]);
    const run5 = await capture(() => setupCmd.run(['--only', 'search'], only.ctx, deps));
    assert.equal(run5.code, 0, run5.out);
    assert.match(run5.out, /Step 7 of 15/);
    assert.doesNotMatch(run5.out, /Step 5 of 15|Step 9 of 15|Step 15 of 15/);
    assert.match(read(path.join(sb.home, 'secrets', 'tools.env')), /^EXA_API_KEY=/m);
    noSecrets(run4.out + run5.out, 'interactive setup output');
  });
});

test('unattended setup with every value in env: steps done through the same module code; MC_MODULES keeps a module off', async (t) => {
  const sb = sandbox();
  addServiceModules(sb.app);
  withProcessEnv(t, { ...CLEAN_ENV, HOME: sb.userHome, MC_HOME: sb.home, MC_MACHINE: 'server', MC_LINK_CLAUDE: '0', MC_NONINTERACTIVE: '1',
    MC_NEW_KEY: SECRETS.MC_NEW_KEY, VENICE_API_KEY: SECRETS.VENICE_API_KEY, OPENROUTER_API_KEY: SECRETS.OPENROUTER_API_KEY, MC_LAPTOP_HOST: 'my-laptop', MC_INSTALL_SERVICE: '1',
    TELEGRAM_BOT_TOKEN: SECRETS.TELEGRAM_BOT_TOKEN, MC_TELEGRAM_OWNER_ID: '12345678', MC_TELEGRAM_GROUP_ID: '-1001234567' });
  const installs = [];
  const sent = [];
  const { ctx, asked } = scriptedCtx(sb, [], { interactive: false });
  const run = await capture(() => setupCmd.run(['--yes', '--engine-bin', sb.engine], ctx, { installService: async () => { installs.push(1); return 0; }, sendTelegram: async () => { sent.push(1); return { ok: true }; } }));
  assert.equal(run.code, 0, run.out);
  const st = readJson(path.join(sb.home, 'state', 'setup.json')).steps;
  assert.deepEqual(OPTIONAL.map((id) => st[id].status), ['skipped', 'skipped', 'skipped', 'done', 'done', 'done', 'skipped', 'done', 'done']);
  const calls = fakeCalls(sb.home);
  assert.deepEqual(calls.filter((c) => c.cmd === 'keys').map((c) => c.argv), [['add', '--daily', '--no-restart'], ['add', '--no-restart']]);
  assert.equal(calls.filter((c) => c.cmd === 'keys')[1].paidFromVeniceEnv, true);
  assert.equal(process.env.MC_NEW_KEY, SECRETS.MC_NEW_KEY, 'the env is put back after the paid-key call');
  assert.deepEqual(calls.filter((c) => c.cmd === 'private').map((c) => c.argv), [['up']]);
  assert.deepEqual(installs, [1]);
  assert.equal(sent.length, 0, 'no test message without a person at the keyboard');
  assert.ok(!asked.some((a) => /Enter = set up now/.test(a.label)), 'unattended: no step choice is asked');
  noSecrets(run.out, 'unattended setup output');

  // MC_MODULES chooses the modules: a step whose module is off is skipped, not turned on behind your back
  const sb2 = sandbox();
  addServiceModules(sb2.app);
  process.env.MC_HOME = sb2.home;
  process.env.MC_MODULES = 'crew';
  const second = scriptedCtx(sb2, [], { interactive: false });
  const run2 = await capture(() => setupCmd.run(['--yes', '--engine-bin', sb2.engine], second.ctx, { installService: async () => 0 }));
  assert.equal(run2.code, 0, run2.out);
  assert.deepEqual(readJson(path.join(sb2.home, 'config.json')).modules.enabled, ['core', 'crew']);
  assert.equal(readJson(path.join(sb2.home, 'state', 'setup.json')).steps.telegram.status, 'skipped');
  assert.equal(fakeCalls(sb2.home).length, 0);
});

test('connect telegram, interactive: hidden token, and a test message only after a yes', async (t) => {
  const sb = sandbox();
  addServiceModules(sb.app);
  withProcessEnv(t, { ...CLEAN_ENV, HOME: sb.userHome, MC_HOME: sb.home, MC_MACHINE: 'server' });
  const sent = [];
  const deps = { sendTelegram: async (_ctx, args) => { sent.push(args); return { ok: true }; } };
  const answers = (yes) => [[/Telegram bot token/, SECRETS.TELEGRAM_BOT_TOKEN], [/telegram\.ownerId/, '12345678'], [/telegram\.groupId/, '-1001234567'], [/Send a test message/, yes]];

  const no = scriptedCtx(sb, answers(false));
  const r1 = await capture(() => connectCmd.run(['telegram'], no.ctx, deps));
  assert.equal(r1.code, 0, r1.out);
  assert.equal(sent.length, 0, 'the user said no: nothing is sent');
  assert.equal(no.asked.find((a) => /Telegram bot token/.test(a.label)).secret, true);

  const yes = scriptedCtx(sb, answers(true));
  const r2 = await capture(() => connectCmd.run(['telegram'], yes.ctx, deps));
  assert.equal(r2.code, 0, r2.out);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].token, SECRETS.TELEGRAM_BOT_TOKEN, 'the token goes to the sender, not to the screen');
  assert.equal(readJson(path.join(sb.home, 'state', 'setup.json')).steps.telegram.status, 'done');
  noSecrets(r1.out + r2.out, 'connect telegram output');

  const unattended = scriptedCtx(sb, [], { interactive: false });
  await capture(() => connectCmd.run(['telegram', '--from-env'], unattended.ctx, deps));
  assert.equal(sent.length, 1, '--from-env never sends a test message');
});

test('connect cheaptokens, interactive: explains the daily keys, adds a daily key, offers the paid key as fallback', async (t) => {
  const sb = sandbox();
  addServiceModules(sb.app);
  withProcessEnv(t, { ...CLEAN_ENV, HOME: sb.userHome, MC_HOME: sb.home, MC_MACHINE: 'server' });
  const { ctx, asked } = scriptedCtx(sb, [[/Add a daily key now/, true], [/paid Venice key as the fallback/, false], [/^key$/, SECRETS.MC_NEW_KEY]]);
  const r = await capture(() => connectCmd.run(['cheaptokens', '--no-start'], ctx));
  assert.equal(r.code, 0, r.out);
  for (const l of CHEAPTOKENS_LINES) assert.ok(r.out.includes(l));
  assert.match(r.out, /one option, not a recommendation/);
  assert.match(r.out, /ops watcher warns you before it expires/);
  assert.deepEqual(asked.filter((a) => a.confirm).map((a) => a.label.trim()), ['Add a daily key now?', 'Add a paid Venice key as the fallback? It does not expire.']);
  assert.deepEqual(fakeCalls(sb.home).filter((c) => c.cmd === 'keys').map((c) => c.argv), [['add', '--daily', '--no-restart']]);
  noSecrets(r.out, 'connect cheaptokens output');
});

test('connect venice against the real private module: a daily key that expires at 00:00 UTC; the proxy is never started here', async (t) => {
  const home = tmp();
  const userHome = tmp();
  withProcessEnv(t, { ...CLEAN_ENV, HOME: userHome, MC_HOME: home, MC_MACHINE: 'server', MC_NEW_KEY: SECRETS.MC_NEW_KEY });
  const sb = { home, app: REPO };
  const { ctx } = scriptedCtx(sb, [], { interactive: false });
  const fetched = [];
  ctx.fetch = async (url, init) => { // a fake Venice: no network
    fetched.push(url);
    assert.equal(init.headers.Authorization, `Bearer ${SECRETS.MC_NEW_KEY}`);
    return { ok: true, status: 200, json: async () => ({ data: { accessPermitted: true, keyExpiration: null, balances: { USD: 0, DIEM: 5, BUNDLED_CREDITS: 0 } } }) };
  };
  const ups = [];
  const { DEPS } = await import('../commands/lib/services.mjs');
  const deps = { command: async (c, mod, name, argv) => { if (name === 'private') { ups.push(argv); return 0; } return DEPS.command(c, mod, name, argv); } };
  const r = await capture(() => connectCmd.run(['venice', '--from-env', '--no-start'], ctx, deps));
  assert.equal(r.code, 0, r.out);
  assert.equal(fetched.length, 1, 'the key was checked once, through the injected fetch');
  assert.match(read(path.join(home, 'secrets', 'models.env')), /^VENICE_DAILY_1=/m);
  const slot = readJson(path.join(home, 'private', 'pools.json')).providers.venice.slots[0];
  assert.equal(slot.kind, 'daily');
  assert.match(slot.expires, /T00:00:00Z$/, 'a daily key ends at the next 00:00 UTC');
  assert.ok(Date.parse(slot.expires) > Date.now() && Date.parse(slot.expires) - Date.now() <= 24 * 3600 * 1000);
  assert.equal(readJson(path.join(home, 'state', 'setup.json')).steps['cheap-models'].status, 'done');
  assert.deepEqual(ups, [], '--no-start');
  assert.equal(statusReport(ctx).steps.find((x) => x.id === 'cheap-models').status, 'done');
  noSecrets(r.out, 'connect venice output');
  noSecrets(read(path.join(home, 'private', 'pools.json')), 'pools.json');
  noSecrets(JSON.stringify(planReport(ctx)), 'the plan');
  assert.equal(planReport(ctx).steps.find((x) => x.id === 'cheap-models').needs.secrets[0].present, true, 'the plan sees the daily key by name');
});

test('the real home was not touched', () => {
  assert.equal(snapshot(realMcHome), realBefore, 'real ~/.0to1 is unchanged');
});
