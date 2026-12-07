// The steps of `0to1 setup`: what each one is, its state, and the two reports.
//
// State file: <home>/state/setup.json
//   { steps:    { <id>: { status: 'done' | 'skipped' | 'pending', at: <ISO time> } },
//     services: { <id>: { status, at } },          // what `0to1 connect <service>` last did
//     …older keys (seenModules, basicDone, linkConsent, completedAt, version) }
//
// A step counts as done when setup recorded it, OR when a check finds its result on disk (a stored
// key, a paired laptop, an installed boot service). So a key added with `0to1 secret set` also
// finishes its step.
//
// ── JSON of `0to1 setup --status --json` ─────────────────────────────────────────────────────────
// {
//   "home": "/abs/path/.0to1",
//   "complete": true,                 // every required step is done
//   "counts": { "done": 6, "skipped": 5, "pending": 0, "not-needed": 1 },
//   "steps": [
//     { "n": 6, "id": "search", "title": "Web search", "required": false,
//       "status": "skipped",          // "done" | "skipped" | "pending" | "not-needed"
//       "at": "2026-01-01T00:00:00.000Z",          // when it got this status; null = never recorded
//       "command": "0to1 connect tavily",          // the one command that finishes the step
//       "commands": ["0to1 connect tavily", "0to1 connect exa"] }
//   ]
// }
//
// ── JSON of `0to1 setup --plan --json` (asks nothing, changes nothing) ───────────────────────────
// {
//   "version": 1,
//   "home": "/abs/path/.0to1",
//   "machine": "server",              // "server" | "laptop"
//   "total": 12,
//   "complete": false,
//   "unattended": "0to1 setup --yes", // runs every step with env values and defaults
//   "secretRule": "…",                // how secrets reach the CLI (never argv, never through an agent)
//   "steps": [
//     { "n": 6, "id": "search", "title": "Web search", "required": false,
//       "status": "skipped", "done": false, "at": null,
//       "value": "Agents can search the web. …", "cost": "Cost: …",
//       "needs": {
//         "secrets": [ { "name": "TAVILY_API_KEY", "scope": "tools", "env": "TAVILY_API_KEY",
//                        "required": false, "present": false, "what": "…" } ],
//         "config":  [ { "key": "server.port", "env": "MC_PORT", "required": false, "set": true } ],
//         "bins":    [ { "name": "npx", "required": true, "present": true } ]
//       },
//       "services": ["tavily", "exa"],
//       "command": "0to1 connect tavily",
//       "commands": ["0to1 connect tavily", "0to1 connect exa"] }
//   ]
// }
// Secret VALUES never appear in either report: only names and true/false.
import { loadModules } from '../../lib/manifest.mjs';
import { color } from '../../lib/log.mjs';
import { table } from './args.mjs';
import { kindOf, loadSetupState } from './home.mjs';
import { SERVICES, serviceConnected } from './services.mjs';

const svc = (id) => SERVICES.find((s) => s.id === id);
const anyConnected = (...ids) => (ctx) => ids.some((id) => serviceConnected(ctx, svc(id)));

const SEC = (name, scope, what, extra = {}) => ({ name, scope, env: name, required: false, what, ...extra });
const CFG = (key, env, extra = {}) => ({ key, env, required: false, ...extra });
const BIN = (name, required = true) => ({ name, required });

/** Order and ids are a contract (docs/ONBOARDING-SPEC.md). */
export const STEPS = [
  { id: 'machine', title: 'Check this machine', required: true,
    needs: { bins: [BIN('node'), BIN('git'), BIN('tmux'), BIN('claude'), BIN('docker', false), BIN('uv', false), BIN('python3', false)] } },
  { id: 'basics', title: 'Basic settings', required: true,
    needs: { config: [CFG('machine.kind', 'MC_MACHINE'), CFG('owner.name', 'MC_OWNER_NAME'), CFG('owner.timezone', 'MC_TIMEZONE'), CFG('server.bind', 'MC_BIND'), CFG('server.port', 'MC_PORT')] } },
  { id: 'claude', title: 'Claude account', required: true, services: ['claude'], detect: anyConnected('claude'),
    needs: { secrets: [SEC('CLAUDE_CODE_OAUTH_TOKEN', 'core', 'Token from "claude setup-token". A server needs it. A laptop can use its Claude Code login.')], bins: [BIN('claude')] } },
  { id: 'autonomy', title: 'Agent autonomy', required: true, detect: (ctx) => typeof ctx.get('agents.autonomous') === 'boolean',
    needs: { config: [CFG('agents.autonomous', 'MC_AUTONOMOUS')] } },
  { id: 'features', title: 'Features', required: true,
    needs: { config: [CFG('modules.enabled', 'MC_MODULES')] } },
  { id: 'import', title: 'Your Claude Code setup', required: false, services: ['import'], detect: anyConnected('import'),
    value: 'Bring in what you already use: skills, agents, plugins, MCP servers, memories and past chats.',
    cost: 'Cost: free. Nothing leaves this machine except a copy from your own laptop, if you choose it.',
    explain: [
      'On the same machine, dashboard agents already use your ~/.claude (skills, agents, plugins, MCP servers, CLAUDE.md).',
      'This step shows that list, and lets you add your skills and MCP servers to private mode and your agents to the role menu.',
      'On a server it can copy your setup from your laptop. It can also fold your project memories into shared memory and continue past chats in the dashboard.',
    ],
    needs: { config: [CFG('import.source', 'MC_IMPORT')] } },
  { id: 'search', title: 'Web search and browsing', required: false, services: ['tavily', 'exa', 'obscura'], detect: anyConnected('tavily', 'exa', 'obscura'),
    value: 'Agents can search the web (Tavily: free plan, 1,000 searches a month) and read pages fast (Obscura: free).',
    cost: 'Cost: free to start (Tavily). Exa is a second, optional search with its own prices.',
    explain: [
      'Tavily and Exa are search services. With a key, agents get a web search tool.',
      'You make the key on the service\'s website. The key stays in your secret store on this machine.',
      'If you skip this, agents have no web search tool. Docs lookup and the browser still work.',
    ],
    needs: { secrets: [SEC('TAVILY_API_KEY', 'tools', 'Tavily key: https://app.tavily.com'), SEC('EXA_API_KEY', 'tools', 'Exa key: https://dashboard.exa.ai/api-keys')], bins: [BIN('npx')] } },
  { id: 'packs', title: 'Skill packs', required: false, services: ['packs'], detect: anyConnected('packs'),
    value: 'Add community skill packs (planning, reviews, frontend design, SEO …) from their official sources.',
    cost: 'Cost: free (open source). Each pack is installed from its own repository or plugin marketplace.',
    explain: [
      'Skill packs teach agents new ways of working. They come from other authors, with their own licenses.',
      'Mission Control installs them from their official sources and does not copy them into this app.',
      'If you skip this, agents still have the skills that ship with Mission Control.',
    ],
    needs: { config: [CFG('packs.enabled', 'MC_PACKS')] } },
  { id: 'cheap-models', title: 'Private and cheap models', required: false, services: ['venice'], detect: anyConnected('venice'),
    value: 'Run chats on private models with your own key. Nothing from these chats goes to your Claude account.',
    cost: 'Cost: you pay the key provider. Daily keys from cheaptokens.ai are discounted and stop at 00:00 UTC. A paid Venice key does not expire.',
    explain: [
      'Private mode sends a chat to a model provider (Venice) through a small proxy on this machine.',
      'It needs a key. A daily key is cheap and ends at 00:00 UTC. A paid Venice key is the fallback.',
      'You can also use your own OpenAI-compatible endpoint.',
      'If you skip this, the private models are in the menu but do not answer.',
    ],
    needs: {
      secrets: [
        SEC('VENICE_DAILY_<n>', 'models', 'A daily Venice key (for example from https://cheaptokens.ai/buy). It expires at 00:00 UTC.', { env: 'MC_NEW_KEY' }),
        SEC('VENICE_API_KEY', 'models', 'A paid Venice key (https://venice.ai/settings/api). The fallback that does not expire.'),
      ],
      config: [CFG('private.provider', 'MC_CFG_PRIVATE_PROVIDER'), CFG('private.endpoint', 'MC_CFG_PRIVATE_ENDPOINT'), CFG('private.defaultModel', 'MC_CFG_PRIVATE_DEFAULTMODEL')],
      bins: [BIN('python3'), BIN('docker', false), BIN('uv', false)],
    } },
  { id: 'telegram', title: 'Telegram', required: false, services: ['telegram'], detect: anyConnected('telegram'),
    value: 'Run and watch your agents from your phone: one topic per session, approve and reject buttons.',
    cost: 'Cost: free. It takes about 5 minutes in the Telegram app.',
    explain: [
      'You make a bot with @BotFather and a group with Topics. The bot posts each agent session there.',
      'Setup asks for the bot token (hidden), your user ID and the group ID.',
      'If you skip this, you use the dashboard in the browser only.',
    ],
    needs: {
      secrets: [SEC('TELEGRAM_BOT_TOKEN', 'tools', 'Bot token from @BotFather: https://t.me/BotFather', { required: true })],
      config: [CFG('telegram.ownerId', 'MC_TELEGRAM_OWNER_ID', { required: true }), CFG('telegram.groupId', 'MC_TELEGRAM_GROUP_ID', { required: true })],
      bins: [BIN('npm')],
    } },
  { id: 'laptop', title: 'Laptop bridge', required: false, services: ['laptop'], detect: anyConnected('laptop'),
    notNeeded: (ctx) => kindOf(ctx) === 'laptop', notNeededText: 'this machine is the laptop',
    value: 'Handoff files land in ~/Desktop/0to1 on your laptop, and agents can use a browser you can watch.',
    cost: 'Cost: free. It needs SSH from this machine to the laptop. Tailscale (free personal plan) is the easy way.',
    explain: [
      'A server has no screen. The bridge copies the notes that agents write for you to your laptop.',
      'It also lets agents drive a browser on the laptop while you watch.',
      'If you skip this, you read handoff notes in the dashboard.',
    ],
    needs: { config: [CFG('laptop.host', 'MC_LAPTOP_HOST', { required: true }), CFG('laptop.user', 'MC_LAPTOP_USER'), CFG('laptop.handoffDir', 'MC_LAPTOP_HANDOFF_DIR')], bins: [BIN('ssh'), BIN('rsync'), BIN('tar'), BIN('tailscale', false)] } },
  { id: 'remote', title: 'Remote access (Tailscale)', required: false, services: ['tailscale'], detect: anyConnected('tailscale'),
    notNeeded: (ctx) => kindOf(ctx) === 'laptop', notNeededText: 'this machine is a laptop',
    value: 'Open the dashboard from your laptop or phone over a private network. The port is never public.',
    cost: 'Cost: free (Tailscale personal plan). It needs sudo once to install.',
    explain: [
      'Tailscale makes a private network between your devices. "tailscale serve" puts the dashboard on it with HTTPS.',
      'Without it, use an SSH tunnel: ssh -L 7777:127.0.0.1:7777 <server>, then open http://127.0.0.1:7777',
      'Never open the dashboard port to the internet: the dashboard can start shells.',
    ],
    needs: { bins: [BIN('tailscale', false)] } },
  { id: 'providers', title: 'More models', required: false, services: ['openrouter', 'cursor'], detect: anyConnected('openrouter', 'cursor'),
    value: 'Pick other models per chat or task: OpenRouter (many models, one key) and Cursor (second-model reviews).',
    cost: 'Cost: you pay each provider for what you use.',
    explain: [
      'The model menu always has your Claude account. A provider key adds more models to it.',
      'If you skip this, agents use your Claude account (and the private models, if you set them up).',
    ],
    needs: { secrets: [SEC('OPENROUTER_API_KEY', 'models', 'OpenRouter key: https://openrouter.ai/keys'), SEC('CURSOR_API_KEY', 'core', 'Cursor key: https://cursor.com/dashboard')] } },
  { id: 'autostart', title: 'Start on boot', required: false, services: ['autostart'], detect: anyConnected('autostart'),
    value: 'Mission Control starts when this machine boots, and restarts if it stops.',
    cost: 'Cost: free. It writes systemd units (Linux) or launchd agents (macOS) for your user.',
    explain: [
      'Without it, you start Mission Control yourself after each reboot: 0to1 start',
      'Remove it at any time: 0to1 service uninstall',
    ],
    needs: { config: [CFG('(boot service)', 'MC_INSTALL_SERVICE')] } },
  { id: 'finish', title: 'Check and finish', required: true, needs: {} },
];

export const TOTAL = STEPS.length;
export const stepNumber = (step) => STEPS.indexOf(step) + 1;

/** A step by id or by number ("6"). → step or null */
export function findStep(idOrNumber) {
  const s = String(idOrNumber ?? '');
  return STEPS.find((st) => st.id === s) ?? (/^\d+$/.test(s) ? STEPS[Number(s) - 1] ?? null : null);
}

/** The commands that finish a step. The first one is the main one. */
export function stepCommands(step) {
  if (step.id === 'cheap-models') return ['0to1 connect cheaptokens', '0to1 connect venice'];
  if (step.services?.length) return step.services.filter((id) => svc(id).primary !== false).map((id) => `0to1 connect ${id}`);
  return [`0to1 setup --only ${step.id}`];
}

/** What setup recorded for a step. An install from before the step engine counts its required steps as done. */
export function recorded(state, id) {
  const rec = state?.steps?.[id];
  if (rec) return rec;
  if (!state?.steps && state?.completedAt && STEPS.find((s) => s.id === id)?.required) return { status: 'done', at: state.completedAt };
  return null;
}

/** Record a status. The time changes only when the status changes. */
export function markStep(state, id, status) {
  state.steps ??= {};
  if (state.steps[id]?.status === status) return state.steps[id];
  state.steps[id] = { status, at: new Date().toISOString() };
  return state.steps[id];
}

/** → { status: 'done' | 'skipped' | 'pending' | 'not-needed', at } */
export function stepStatus(ctx, state, step) {
  const rec = recorded(state, step.id);
  const at = rec?.at ?? null;
  if (rec?.status === 'done') return { status: 'done', at };
  let found = false;
  try { found = !!step.detect?.(ctx); } catch { /* a broken check is "not found" */ }
  if (found) return { status: 'done', at };
  if (step.notNeeded?.(ctx)) return { status: 'not-needed', at };
  return { status: rec?.status === 'skipped' ? 'skipped' : 'pending', at };
}

/** The checklist. Shape: see the comment at the top of this file. */
export function statusReport(ctx, state = loadSetupState(ctx.paths)) {
  const steps = STEPS.map((step, i) => {
    const { status, at } = stepStatus(ctx, state, step);
    const commands = stepCommands(step);
    return { n: i + 1, id: step.id, title: step.title, required: step.required, status, at, command: commands[0], commands };
  });
  const counts = { done: 0, skipped: 0, pending: 0, 'not-needed': 0 };
  for (const s of steps) counts[s.status]++;
  return { home: ctx.paths.root, complete: steps.every((s) => !s.required || s.status === 'done'), counts, steps };
}

const STATUS_TEXT = { done: () => color.green('done'), skipped: () => color.yellow('skipped'), pending: () => color.red('to do'), 'not-needed': () => color.dim('not needed') };

export function printStatus(report) {
  const rows = report.steps.map((s) => [
    String(s.n).padStart(2),
    `${s.title}${s.required ? '' : color.dim(' (optional)')}`,
    STATUS_TEXT[s.status](),
    s.status === 'done' || s.status === 'not-needed' ? '' : s.commands.join('   or: '),
  ]);
  console.log(table([[' #', 'STEP', 'STATUS', 'FINISH IT WITH'], ...rows]));
  const open = report.steps.filter((s) => s.required && s.status !== 'done');
  console.log('');
  if (open.length) console.log(`${open.length} required step${open.length > 1 ? 's are' : ' is'} not done: ${open.map((s) => `${s.title} (${s.command})`).join(', ')}.`);
  else if (report.counts.skipped) console.log(`Setup is complete. ${report.counts.skipped} optional step${report.counts.skipped > 1 ? 's were' : ' was'} skipped. Finish one at any time with its command.`);
  else console.log('Setup is complete.');
}

function moduleBins(ctx, ids) {
  const mods = loadModules(ctx.app);
  const out = [];
  for (const id of ids) for (const b of mods.find((m) => m.id === id)?.requires?.bins ?? []) out.push(BIN(b.name, !b.optional));
  return out;
}

/** The plan for agents. Shape: see the comment at the top of this file. Reads only. */
export function planReport(ctx, state = loadSetupState(ctx.paths)) {
  const has = (v) => v !== undefined && v !== null && v !== '';
  const steps = STEPS.map((step, i) => {
    const { status, at } = stepStatus(ctx, state, step);
    const commands = stepCommands(step);
    const needs = step.needs ?? {};
    const bins = new Map();
    for (const b of [...(needs.bins ?? []), ...(step.id === 'telegram' ? moduleBins(ctx, ['telegram']) : [])]) if (!bins.has(b.name)) bins.set(b.name, b);
    return {
      n: i + 1, id: step.id, title: step.title, required: step.required, status, done: status === 'done', at,
      value: step.value ?? '', cost: step.cost ?? '',
      needs: {
        secrets: (needs.secrets ?? []).map((s) => ({
          name: s.name, scope: s.scope, env: s.env, required: !!s.required, what: s.what,
          present: s.name.includes('<') ? hasDailyKey(ctx) : ctx.secrets.has(s.name),
        })),
        config: (needs.config ?? []).map((c) => ({ key: c.key, env: c.env, required: !!c.required, set: c.key.startsWith('(') ? status === 'done' : has(ctx.get(c.key)) })),
        bins: [...bins.values()].map((b) => ({ name: b.name, required: b.required, present: !!ctx.which(b.name) })),
      },
      services: step.services ?? [],
      command: commands[0], commands,
    };
  });
  return {
    version: 1,
    home: ctx.paths.root,
    machine: kindOf(ctx),
    total: TOTAL,
    complete: steps.every((s) => !s.required || s.done),
    unattended: '0to1 setup --yes',
    secretRule: 'Secrets never go on the command line and never through an agent. The user runs the hidden-input command (0to1 connect <service>), or sets the env variable named in "env" and runs it with --from-env.',
    steps,
  };
}

/** A daily key is in the pool (names only; values are not read). */
function hasDailyKey(ctx) {
  return ctx.secrets.list().some((s) => /_DAILY_\d+$/.test(s.name));
}
