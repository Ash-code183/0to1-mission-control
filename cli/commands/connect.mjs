// `0to1 connect [service]` — set up one integration now, or list them all.
// It asks the same questions as the matching step of `0to1 setup` (the code is shared: lib/services.mjs)
// and records the step as done or skipped.
//
// A secret is never an argument. It comes from a hidden prompt, or with --from-env (or without a
// terminal) from the environment variable the service documents.
//
// JSON of `0to1 connect --json`:
//   { "services": [ { "id": "venice", "aliases": ["cheaptokens"], "title": "…", "what": "…",
//                     "status": "connected" | "skipped" | "not set up",
//                     "step": "cheap-models" | null,
//                     "env": [ { "name": "MC_NEW_KEY", "secret": true, "what": "…" } ],
//                     "command": "0to1 connect venice" } ] }
import { log, color } from '../lib/log.mjs';
import { parseFlags, table } from './lib/args.mjs';
import { ensureHome, loadSetupState, saveSetupState } from './lib/home.mjs';
import { SERVICES, DEPS, findService, serviceConnected } from './lib/services.mjs';
import { STEPS, stepStatus, markStep } from './lib/steps.mjs';

const NO_ARGV = 'Secrets never go on the command line. Run the command without the value: it asks with hidden input. Or use --from-env.';

function serviceStatus(ctx, state, svc) {
  if (serviceConnected(ctx, svc)) return 'connected';
  return state.services?.[svc.id]?.status === 'skipped' ? 'skipped' : 'not set up';
}

/** → the JSON document described at the top of this file. Reads only. */
export function connectReport(ctx, state = loadSetupState(ctx.paths)) {
  return {
    services: SERVICES.map((svc) => ({
      id: svc.id, aliases: svc.aliases ?? [], title: svc.title, what: svc.what,
      status: serviceStatus(ctx, state, svc), step: svc.step,
      env: svc.env.map((e) => ({ name: e.name, secret: !!e.secret, what: e.what })),
      command: `0to1 connect ${svc.id}`,
    })),
  };
}

function printList(report) {
  const mark = { connected: color.green('connected'), skipped: color.yellow('skipped'), 'not set up': color.dim('not set up') };
  console.log(table([
    ['SERVICE', 'STATUS', 'WHAT IT GIVES YOU'],
    ...report.services.map((s) => [s.aliases.length ? `${s.id} (${s.aliases.join(', ')})` : s.id, mark[s.status], s.what]),
  ]));
  console.log('\nSet one up: 0to1 connect <service>     Skip one: 0to1 connect <service> --skip');
  console.log('The whole checklist: 0to1 setup --status');
}

/** Record what happened to the service and to its setup step. */
function record(ctx, state, svc, status) {
  state.services ??= {};
  state.services[svc.id] = { status, at: new Date().toISOString() };
  const step = STEPS.find((st) => st.id === svc.step);
  if (!step || svc.primary === false) return;
  const others = step.services.map((id) => SERVICES.find((x) => x.id === id)).filter((x) => x.primary !== false);
  if (status === 'done' || others.some((x) => serviceConnected(ctx, x))) markStep(state, step.id, 'done');
  else if (status === 'skipped' && stepStatus(ctx, state, step).status !== 'done') {
    // a step with two services is skipped when every one of them is skipped
    if (others.every((x) => state.services[x.id]?.status === 'skipped')) markStep(state, step.id, 'skipped');
  }
}

export default {
  name: 'connect',
  summary: 'Set up one integration: search keys, private models, Telegram, laptop, more models, boot service',
  usage: '0to1 connect [service] [--skip] [--from-env] [--no-start] [--json]',
  help: [
    'No service: list every integration with its status.',
    '--skip      Do not set it up. Record it as skipped (setup stops asking).',
    '--from-env  Ask nothing. Read the values from the environment variables below.',
    '            Without a terminal, this is the default.',
    '--no-start  venice/cheaptokens only: do not start the private proxy.',
    '--json      With no service: print the list for programs.',
    '',
    'Secrets come from a hidden prompt or from the environment. Never from the command line.',
    '',
    'Services and the environment variables that --from-env reads:',
    ...SERVICES.map((s) => `  ${(s.aliases?.length ? `${s.id} (${s.aliases.join(', ')})` : s.id).padEnd(22)} ${s.env.map((e) => e.name).join(', ') || '(none)'}`),
  ].join('\n'),
  /** deps: replacements for lib/services.mjs DEPS (tests). */
  async run(argv, ctx, deps = {}) {
    let flags;
    let rest;
    try {
      ({ flags, rest } = parseFlags(argv, { bool: ['skip', 'from-env', 'no-start', 'json'] }));
    } catch {
      // Do not print the argument back: it may hold a secret.
      log.err(`Unknown option. ${NO_ARGV}`);
      return 2;
    }
    const [name, ...extra] = rest;
    if (extra.length) { log.err(`Too many arguments. Give the service name only. ${NO_ARGV}`); return 2; }
    if (!name) {
      const report = connectReport(ctx);
      if (flags.json) console.log(JSON.stringify(report, null, 2));
      else printList(report);
      return 0;
    }
    const svc = findService(name);
    if (!svc) {
      log.err(`Unknown service. Services: ${SERVICES.map((s) => s.id).join(', ')} (cheaptokens = venice).`);
      return 2;
    }
    ensureHome(ctx.paths);
    const state = loadSetupState(ctx.paths);
    const save = () => saveSetupState(ctx.paths, state);

    if (flags.skip) {
      record(ctx, state, svc, 'skipped');
      save();
      log.ok(`${svc.title}: recorded as skipped. Set it up at any time: 0to1 connect ${svc.id}`);
      return 0;
    }
    if (flags['from-env']) process.env.MC_NONINTERACTIVE = '1';
    const live = ctx.isInteractive();
    console.log(color.bold(svc.title));
    if (live) console.log(`  ${svc.what}`);

    let res;
    try {
      res = await svc.run(ctx, { inSetup: false, inStep: false, noStart: !!flags['no-start'], hooksRun: new Set(), state, deps: { ...DEPS, ...deps } });
    } catch (err) {
      log.err(`${svc.title}: ${err.message}`);
      return 1;
    }
    if (res.status === 'done') {
      record(ctx, state, svc, 'done');
      save();
      (res.warn ? log.warn : log.ok)(`${svc.title}: ${res.detail || 'done'}.`);
      log.dim('  The checklist: 0to1 setup --status');
      return 0;
    }
    save(); // the link consent and module changes a handler may have recorded
    log.warn(`${svc.title}: not set up${res.detail ? ` (${res.detail})` : ''}.`);
    if (!live) {
      const names = svc.env.filter((e) => e.secret || /HOST/.test(e.name)).map((e) => e.name);
      if (names.length) console.log(`  Set ${names.join(' or ')} in the environment, or run this command in a terminal: 0to1 connect ${svc.id}`);
    } else console.log(`  Try again at any time: 0to1 connect ${svc.id}`);
    return 1;
  },
};
