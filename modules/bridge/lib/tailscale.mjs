// Remote access with Tailscale: detect it, install it with consent, share the dashboard on the
// private network with `tailscale serve`. Never Funnel (Funnel is public).
//
// Everything that builds a command line or reads command output is a pure function (tested).
// Everything that runs a command takes `run(argv, opts)` (captured output) or `tty(argv)` (the user's
// terminal: sudo password, login link), so tests never touch the real Tailscale or sudo.
//
// Commands, checked against the Tailscale docs on 2026-12-07:
//   tailscale serve --bg <port>        https://tailscale.com/docs/reference/tailscale-cli/serve
//   tailscale serve status --json      (same page)
//   tailscale serve reset · tailscale funnel reset     https://tailscale.com/docs/reference/tailscale-cli
//   tailscale status --json            https://tailscale.com/docs/reference/tailscale-cli  ("format may change")
//   curl -fsSL https://tailscale.com/install.sh | sh   https://tailscale.com/download/linux
// On Linux a port target needs root or the operator setting, so we run serve with sudo.
import { spawnSync } from 'node:child_process';
import { realRun } from './bridge.mjs';

export const INSTALL_LINUX = 'curl -fsSL https://tailscale.com/install.sh | sh';
export const INSTALL_MAC = 'brew install --cask tailscale';
export const MODE_SERVE = 'tailscale-serve';
export const MODE_TUNNEL = 'ssh-tunnel';

export const ABOUT = [
  'Tailscale makes a private network between your own devices. The personal plan is free.',
  'With "tailscale serve" you open the dashboard from your laptop or phone with HTTPS. Only your devices can reach it.',
  'Mission Control never uses Funnel: Funnel puts a page on the public internet.',
];

// ---------- command lines (pure) ----------
const sudo = (platform, argv) => (platform === 'darwin' ? argv : ['sudo', ...argv]);
export const versionArgv = () => ['tailscale', 'version'];
export const statusArgv = () => ['tailscale', 'status', '--json'];
export const serveStatusArgv = () => ['tailscale', 'serve', 'status', '--json'];
export const installArgv = () => ['sh', '-c', INSTALL_LINUX];
export const upArgv = (platform = process.platform) => sudo(platform, ['tailscale', 'up']);

function portOf(port) {
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`"${port}" is not a port number`);
  return n;
}
/** Share one local port with the tailnet over HTTPS, in the background. Never `funnel`. */
export function serveArgv(port, platform = process.platform) {
  return sudo(platform, ['tailscale', 'serve', '--bg', String(portOf(port))]);
}
export const serveResetArgv = (platform = process.platform) => sudo(platform, ['tailscale', 'serve', 'reset']);
export const funnelResetArgv = (platform = process.platform) => sudo(platform, ['tailscale', 'funnel', 'reset']);
/** The fallback without Tailscale. The user runs it on the laptop. */
export function tunnelCommand(port, server = '<user>@<server>') {
  const p = portOf(port);
  return `ssh -N -L ${p}:127.0.0.1:${p} ${server}`;
}

// ---------- reading command output (pure) ----------
const trimDot = (s) => String(s ?? '').trim().replace(/\.$/, '');
const json = (text) => { try { return JSON.parse(text); } catch { return null; } };

/**
 * `tailscale status --json` → { running, backendState, dnsName, hostName, ips, peers }.
 * peers: [{ name, dnsName, os, online }] — names only. Addresses stay in `ips` (this machine's own)
 * and are never printed.
 */
export function parseStatus(stdout) {
  const doc = json(stdout);
  if (!doc || typeof doc !== 'object') return { running: false, backendState: '', dnsName: '', hostName: '', ips: [], peers: [] };
  const self = doc.Self ?? {};
  const peers = Object.values(doc.Peer ?? {}).map((p) => {
    const dnsName = trimDot(p?.DNSName);
    return { name: dnsName.split('.')[0] || String(p?.HostName ?? '').trim(), dnsName, os: String(p?.OS ?? ''), online: !!p?.Online };
  }).filter((p) => p.name).sort((a, b) => a.name.localeCompare(b.name));
  return {
    running: doc.BackendState === 'Running',
    backendState: String(doc.BackendState ?? ''),
    dnsName: trimDot(self.DNSName),
    hostName: String(self.HostName ?? ''),
    ips: Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs.map(String) : [],
    peers,
  };
}

/**
 * `tailscale serve status --json` → { ports, funnel }.
 * ports: the local ports that serve forwards to. funnel: true when any entry is public.
 * The document is Tailscale's serve config: Web.<host:port>.Handlers.<path>.Proxy and AllowFunnel.<host:port>.
 */
export function parseServe(stdout) {
  const out = { ports: [], funnel: false };
  const walk = (o, key) => {
    if (!o || typeof o !== 'object') return;
    if (key === 'AllowFunnel') { if (Object.values(o).some((v) => v === true)) out.funnel = true; return; }
    for (const [k, v] of Object.entries(o)) {
      if (k === 'Proxy' && typeof v === 'string') {
        const m = /:(\d{1,5})(?:\/.*)?$/.exec(v);
        if (m && !out.ports.includes(Number(m[1]))) out.ports.push(Number(m[1]));
      } else walk(v, k);
    }
  };
  walk(json(stdout), '');
  return out;
}
export const serveMatches = (serve, port) => serve.ports.includes(Number(port));
export const remoteUrl = (dnsName) => (trimDot(dnsName) ? `https://${trimDot(dnsName)}` : '');

/** The commands that are still to do, in order. → [{ text, command }] (command '' = a step without one) */
export function pendingSteps(state, { platform = process.platform, port, serve = true } = {}) {
  const steps = [];
  if (!state.installed) {
    if (platform === 'darwin') steps.push({ text: 'Install Tailscale from the Mac App Store. Or install it with Homebrew.', command: INSTALL_MAC });
    else steps.push({ text: 'Install Tailscale with its official installer. It asks for your sudo password.', command: INSTALL_LINUX });
  }
  if (!state.running) {
    if (platform === 'darwin') steps.push({ text: 'Open the Tailscale app and sign in.', command: '' });
    else steps.push({ text: 'Connect this machine. The command prints a login link. Open the link and sign in.', command: upArgv(platform).join(' ') });
  }
  if (serve && !state.served) steps.push({ text: 'Share the dashboard with your own devices only (never use "tailscale funnel").', command: serveArgv(port, platform).join(' ') });
  if (steps.length) steps.push({ text: 'Check the result.', command: '0to1 connect tailscale' });
  return steps;
}

// ---------- running things ----------
/** A command in the user's terminal (sudo password, login link). → { code } */
export function realTty(argv) {
  const r = spawnSync(argv[0], argv.slice(1), { stdio: 'inherit' });
  return { code: r.status ?? (r.error ? 127 : 1) };
}

/** → { installed, running, dnsName, hostName, ips, peers, served, funnel, servePorts } */
export function detect(run = realRun, { port } = {}) {
  const installed = run(versionArgv(), { timeoutMs: 8000 }).code === 0;
  const none = { installed, ...parseStatus(''), served: false, funnel: false, servePorts: [] };
  if (!installed) return none;
  const st = run(statusArgv(), { timeoutMs: 8000 });
  const status = parseStatus(st.code === 0 ? st.stdout : '');
  if (!status.running) return { ...none, ...status };
  const sv = run(serveStatusArgv(), { timeoutMs: 8000 });
  const serve = parseServe(sv.code === 0 ? sv.stdout : '');
  return { installed, ...status, served: port !== undefined && serveMatches(serve, port), funnel: serve.funnel, servePorts: serve.ports };
}

async function writeHandoff(ctx, steps, where) {
  try {
    const { create } = await import('../../handoffs/lib/handoffs.mjs');
    return create({
      dir: ctx.paths.handoffs,
      topic: 'remote-access',
      what: 'Set up Tailscale so that you can open the dashboard from your laptop or phone',
      why: 'These commands need sudo and a login in your browser. Mission Control does not run them without you',
      from: '0to1 connect tailscale',
      steps: steps.map((s) => ({ text: s.text, commands: s.command ? [{ where, command: s.command }] : [] })),
    });
  } catch (err) {
    ctx.log.warn(`Could not write the handoff file: ${err.message}`);
    return null;
  }
}

const done = (detail) => ({ status: 'done', detail });
const pending = (detail) => ({ status: 'pending', detail });

/**
 * The guided flow of `0to1 connect tailscale` and of setup step "remote".
 *   o.serve  false = only install and connect (the laptop bridge needs no shared dashboard)
 *   o.run / o.tty  runners (tests inject fakes)
 * sudo and the installer run only after a "yes" typed in an interactive terminal. Without a terminal
 * the commands go into a handoff file and the result is pending.
 * → { status: 'done' | 'pending', detail }
 */
export async function connectTailscale(ctx, o = {}) {
  const run = o.run ?? realRun;
  const tty = o.tty ?? realTty;
  const serve = o.serve !== false;
  const platform = ctx.platform;
  const port = ctx.config.server.port;
  const live = ctx.isInteractive();
  const say = (m) => ctx.log.info(`  ${m}`);
  const look = () => detect(run, { port });
  const record = (st) => {
    const url = remoteUrl(st.dnsName);
    if (ctx.get('remote.mode') !== MODE_SERVE) ctx.set('remote.mode', MODE_SERVE);
    if (url && ctx.get('remote.url') !== url) ctx.set('remote.url', url);
    ctx.log.ok(`The dashboard is on your private network: ${url || '(run "tailscale serve status" to see the address)'}`);
    say('Open it on any device that is signed in to your Tailscale account.');
    return done(`the dashboard is at ${url || 'your Tailscale address'}`);
  };
  const leftover = (st, why) => {
    for (const s of pendingSteps(st, { platform, port, serve })) say(s.command ? `${s.text}\n      ${s.command}` : s.text);
    return pending(why);
  };

  let st = look();
  if (st.funnel) ctx.log.warn(`Tailscale Funnel is on. It can put a page of this machine on the public internet. Turn it off: ${funnelResetArgv(platform).join(' ')}`);
  if (st.running && (!serve || st.served)) {
    if (!serve) { ctx.log.ok(`Tailscale runs on this machine${st.dnsName ? ` (${st.dnsName})` : ''}.`); return done('Tailscale runs on this machine'); }
    return record(st);
  }

  if (!live) {
    const h = await writeHandoff(ctx, pendingSteps(st, { platform, port, serve }), o.where ?? 'server');
    if (h) ctx.log.info(`The steps are in the handoff file ${h.file}. Run them in a terminal, then run: 0to1 connect tailscale`);
    return pending(h ? `the steps are in the handoff file ${h.file}` : 'Tailscale is not set up yet');
  }

  for (const l of ABOUT) say(l);
  if (serve) {
    say(`Without Tailscale, use an SSH tunnel from your laptop: ${tunnelCommand(port)}`);
    const pick = await ctx.ask('  Use Tailscale or an SSH tunnel?', { default: 'tailscale', choices: ['tailscale', MODE_TUNNEL] });
    if (pick === MODE_TUNNEL) {
      ctx.set('remote.mode', MODE_TUNNEL);
      ctx.log.ok('Remote access: SSH tunnel. Nothing was installed.');
      say(`On your laptop run: ${tunnelCommand(port)}`);
      say(`Then open: http://127.0.0.1:${port}`);
      return done('you use an SSH tunnel');
    }
  }

  if (!st.installed) {
    if (platform === 'darwin') return leftover(st, 'install the Tailscale app, then run this command again');
    say(`The official installer needs sudo. It runs: ${INSTALL_LINUX}`);
    if (!(await ctx.confirm('  Install Tailscale now?', false))) return leftover(st, 'you chose to install Tailscale yourself');
    const r = tty(installArgv());
    st = look();
    if (!st.installed) return leftover(st, `the installer did not finish (exit ${r.code})`);
    ctx.log.ok('Tailscale is installed.');
  }
  if (!st.running) {
    if (platform === 'darwin') return leftover(st, 'open the Tailscale app and sign in, then run this command again');
    say(`The next command prints a login link. Open the link in a browser and sign in: ${upArgv(platform).join(' ')}`);
    if (!(await ctx.confirm('  Connect this machine to Tailscale now?', false))) return leftover(st, 'you chose to connect Tailscale yourself');
    const r = tty(upArgv(platform));
    st = look();
    if (!st.running) return leftover(st, `Tailscale is not connected (exit ${r.code})`);
    ctx.log.ok(`Tailscale is connected${st.dnsName ? ` as ${st.dnsName}` : ''}.`);
  }
  if (!serve) return done('Tailscale runs on this machine');
  if (st.served) return record(st);

  if (st.servePorts.length) ctx.log.warn(`Tailscale serve points to port ${st.servePorts.join(', ')}, but the dashboard uses port ${port}.`);
  say(`This shares the dashboard with your own devices only: ${serveArgv(port, platform).join(' ')}`);
  if (!(await ctx.confirm('  Share the dashboard on your private network now?', false))) return leftover(st, 'you chose to run tailscale serve yourself');
  const r = tty(serveArgv(port, platform));
  st = look();
  if (!st.served) {
    say('If Tailscale printed a link to turn on HTTPS, open it and say yes. Then run this command again.');
    return leftover(st, `tailscale serve did not start (exit ${r.code})`);
  }
  return record(st);
}

// ---------- doctor ----------
const LOCAL_BINDS = new Set(['127.0.0.1', 'localhost', '::1']);
const OPEN_BINDS = new Set(['0.0.0.0', '::']);

/**
 * Remote-access checks for a server → [{ name, ok, warn, detail, fix }].
 * `st` is the result of detect(); pass it in tests.
 */
export function remoteChecks(ctx, st, platform = ctx.platform) {
  const out = [];
  const { bind, port } = ctx.config.server;
  const tunnel = ctx.get('remote.mode') === MODE_TUNNEL;
  const tailnet = st.ips.includes(bind);
  const open = OPEN_BINDS.has(bind);
  out.push({
    name: 'remote: dashboard address',
    ok: true,
    warn: !LOCAL_BINDS.has(bind) && !tailnet,
    detail: LOCAL_BINDS.has(bind) ? `${bind} (this machine only)`
      : tailnet ? 'the Tailscale address of this machine (your private network only)'
        : open ? `${bind}: every network can reach the dashboard${st.running ? '. Tailscale does not need this' : ', and Tailscale does not run'}`
          : `${bind}: make sure that this address is not public`,
    fix: LOCAL_BINDS.has(bind) || tailnet ? undefined : '0to1 config set server.bind 127.0.0.1 && 0to1 restart',
  });
  out.push({
    name: 'remote: tailscale',
    ok: true,
    warn: !st.running && !tunnel,
    detail: st.running ? `running${st.dnsName ? ` as ${st.dnsName}` : ''}` : tunnel ? 'not used (you chose an SSH tunnel)' : st.installed ? 'installed, but not connected' : 'not installed',
    fix: st.running || tunnel ? undefined : '0to1 connect tailscale',
  });
  if (st.funnel) {
    out.push({ name: 'remote: funnel', ok: false, detail: 'Tailscale Funnel is on: a page of this machine can be public', fix: funnelResetArgv(platform).join(' ') });
  }
  if (st.running) {
    const other = st.servePorts.filter((p) => p !== Number(port));
    out.push({
      name: 'remote: serve',
      ok: true,
      warn: !st.served && !tunnel,
      detail: st.served ? `${remoteUrl(st.dnsName) || 'your Tailscale address'} → port ${port}`
        : other.length ? `serve points to port ${other.join(', ')}, but the dashboard uses port ${port}`
          : tunnel ? 'not shared (you chose an SSH tunnel)' : 'the dashboard is not shared on your private network',
      fix: st.served || (tunnel && !other.length) ? undefined
        : other.length ? `${serveResetArgv(platform).join(' ')} && ${serveArgv(port, platform).join(' ')}` : '0to1 connect tailscale',
    });
  }
  return out;
}
