// Remote access with Tailscale. No test here reaches the real `tailscale`, `sudo` or `ssh`:
// runners are fakes, and the one test that starts real processes has a PATH with fake scripts only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeCtx } from '../../../cli/lib/ctx.mjs';
import { SERVICES, serveHasPort, remoteReady } from '../../../cli/commands/lib/services.mjs';
import * as B from '../lib/bridge.mjs';
import * as T from '../lib/tailscale.mjs';
import command, { pairPeers, pickPeer } from '../cli.mjs';
import { doctor, remoteDoctor } from '../doctor.mjs';

const NAME = 'box.example-net.ts.net';
const STATUS = JSON.stringify({
  BackendState: 'Running',
  Self: { HostName: 'box', DNSName: `${NAME}.`, TailscaleIPs: ['fd7a:115c:a1e0::1'], OS: 'linux' },
  Peer: {
    'nodekey:b': { HostName: 'Phone', DNSName: 'phone.example-net.ts.net.', OS: 'iOS', Online: false, TailscaleIPs: ['fd7a:115c:a1e0::3'] },
    'nodekey:a': { HostName: 'My Laptop', DNSName: 'my-laptop.example-net.ts.net.', OS: 'macOS', Online: true, TailscaleIPs: ['fd7a:115c:a1e0::2'] },
  },
});
const serveDoc = (port, { funnel = false } = {}) => JSON.stringify({
  TCP: { 443: { HTTPS: true } },
  Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } },
  ...(funnel ? { AllowFunnel: { [`${NAME}:443`]: true } } : {}),
});

function tmpCtx({ interactive = false, answers = {}, platform = 'linux' } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-ts-'));
  const ctx = makeCtx({ home });
  const lines = [];
  const asked = [];
  const f = (...a) => lines.push(a.join(' '));
  const pick = (label, def) => { for (const [re, v] of Object.entries(answers)) if (new RegExp(re).test(label)) return v; return def; };
  Object.assign(ctx, {
    platform,
    log: { lines, info: f, ok: f, warn: f, err: f, step: f, dim: f },
    asked,
    isInteractive: () => interactive,
    confirm: async (label, def) => { asked.push(label); return interactive ? pick(label, def) : def; },
    ask: async (label, o = {}) => { asked.push(label); return (interactive ? pick(label, undefined) : undefined) ?? (o.env && process.env[o.env]) ?? o.default ?? ''; },
  });
  fs.mkdirSync(ctx.paths.handoffs, { recursive: true });
  return ctx;
}

/** A fake machine: `world` says what is installed, connected and shared. tty commands change it. */
function machine(world = {}) {
  const w = { installed: false, running: false, servePort: null, funnel: false, ...world };
  const ran = [];
  const run = (argv) => {
    ran.push(argv.join(' '));
    const cmd = argv.join(' ');
    if (argv[0] !== 'tailscale') return { code: 0, stdout: '', stderr: '' };
    if (!w.installed) return { code: 127, stdout: '', stderr: 'not found' };
    if (cmd === 'tailscale version') return { code: 0, stdout: '1.99.0\n', stderr: '' };
    if (cmd === 'tailscale status --json') return { code: 0, stdout: w.running ? STATUS : JSON.stringify({ BackendState: 'NeedsLogin', Self: {} }), stderr: '' };
    if (cmd === 'tailscale serve status --json') return { code: 0, stdout: w.servePort ? serveDoc(w.servePort, { funnel: w.funnel }) : '{}', stderr: '' };
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  const typed = [];
  const tty = (argv) => {
    const cmd = argv.join(' ');
    typed.push(cmd);
    if (cmd === `sh -c ${T.INSTALL_LINUX}`) w.installed = true;
    else if (cmd === 'sudo tailscale up') w.running = true;
    else if (/^sudo tailscale serve --bg \d+$/.test(cmd)) w.servePort = Number(argv.at(-1));
    return { code: 0 };
  };
  return { w, run, tty, ran, typed };
}

// ---------- pure ----------
test('command lines: the documented serve syntax, sudo on Linux, never funnel', () => {
  assert.deepEqual(T.serveArgv(7777, 'linux'), ['sudo', 'tailscale', 'serve', '--bg', '7777']);
  assert.deepEqual(T.serveArgv(7777, 'darwin'), ['tailscale', 'serve', '--bg', '7777']);
  assert.deepEqual(T.upArgv('linux'), ['sudo', 'tailscale', 'up']);
  assert.deepEqual(T.statusArgv(), ['tailscale', 'status', '--json']);
  assert.deepEqual(T.serveStatusArgv(), ['tailscale', 'serve', 'status', '--json']);
  assert.deepEqual(T.installArgv(), ['sh', '-c', 'curl -fsSL https://tailscale.com/install.sh | sh']);
  assert.throws(() => T.serveArgv('7777; reboot'), /not a port/);
  assert.throws(() => T.serveArgv(0), /not a port/);
  assert.equal(T.tunnelCommand(7777), 'ssh -N -L 7777:127.0.0.1:7777 <user>@<server>');
  for (const argv of [T.serveArgv(7777, 'linux'), T.upArgv('linux'), T.installArgv()]) assert.ok(!argv.join(' ').includes('funnel'));
  assert.deepEqual(T.funnelResetArgv('linux'), ['sudo', 'tailscale', 'funnel', 'reset'], 'the only funnel command turns it off');
});

test('status: running, own name, peers by name only (no addresses)', () => {
  const st = T.parseStatus(STATUS);
  assert.equal(st.running, true);
  assert.equal(st.dnsName, NAME);
  assert.deepEqual(st.peers, [
    { name: 'my-laptop', dnsName: 'my-laptop.example-net.ts.net', os: 'macOS', online: true },
    { name: 'phone', dnsName: 'phone.example-net.ts.net', os: 'iOS', online: false },
  ]);
  assert.ok(!JSON.stringify(st.peers).includes('fd7a'), 'peer addresses are dropped');
  assert.equal(T.parseStatus('Tailscale is stopped.').running, false);
  assert.equal(T.parseStatus(JSON.stringify({ BackendState: 'NeedsLogin' })).running, false);
  assert.equal(T.remoteUrl(`${NAME}.`), `https://${NAME}`);
});

test('serve status: target ports and the funnel flag', () => {
  assert.deepEqual(T.parseServe(serveDoc(7777)), { ports: [7777], funnel: false });
  assert.equal(T.parseServe(serveDoc(7777, { funnel: true })).funnel, true);
  assert.deepEqual(T.parseServe('{}'), { ports: [], funnel: false });
  assert.deepEqual(T.parseServe('not json'), { ports: [], funnel: false });
  assert.equal(T.serveMatches(T.parseServe(serveDoc(3000)), 7777), false);
  assert.equal(serveHasPort(JSON.parse(serveDoc(7777)), 7777), true);
  assert.equal(serveHasPort(JSON.parse(serveDoc(17777)), 7777), false, 'port 17777 is not port 7777');
  assert.equal(serveHasPort(null, 7777), false);
});

test('pending steps: only what is left, each with its exact command', () => {
  const all = T.pendingSteps({ installed: false, running: false, served: false }, { platform: 'linux', port: 7777 });
  assert.deepEqual(all.map((s) => s.command), [T.INSTALL_LINUX, 'sudo tailscale up', 'sudo tailscale serve --bg 7777', '0to1 connect tailscale']);
  assert.deepEqual(T.pendingSteps({ installed: true, running: true, served: false }, { platform: 'linux', port: 8080 }).map((s) => s.command), ['sudo tailscale serve --bg 8080', '0to1 connect tailscale']);
  assert.deepEqual(T.pendingSteps({ installed: true, running: true, served: true }, { platform: 'linux', port: 7777 }), []);
  assert.match(T.pendingSteps({ installed: false, running: false }, { platform: 'darwin', port: 7777, serve: false })[0].command, /brew install --cask tailscale/);
});

// ---------- the guided flow ----------
test('connect: already shared → done, records the address, runs nothing', async () => {
  const ctx = tmpCtx({ interactive: true });
  const m = machine({ installed: true, running: true, servePort: 7777 });
  const r = await T.connectTailscale(ctx, m);
  assert.equal(r.status, 'done');
  assert.deepEqual(m.typed, []);
  assert.deepEqual(ctx.asked, []);
  assert.equal(ctx.get('remote.url'), `https://${NAME}`);
  assert.equal(ctx.get('remote.mode'), 'tailscale-serve');
});

test('connect without a terminal: nothing runs; the commands go into a handoff file; pending', async () => {
  const ctx = tmpCtx({ interactive: false });
  const m = machine();
  const r = await T.connectTailscale(ctx, m);
  assert.equal(r.status, 'pending');
  assert.deepEqual(m.typed, [], 'no installer, no sudo');
  assert.deepEqual(ctx.asked, []);
  const file = fs.readdirSync(ctx.paths.handoffs).find((f) => /^\d{4}-\d{2}-\d{2}-remote-access\.txt$/.test(f));
  assert.ok(file, 'a handoff file exists');
  const text = fs.readFileSync(path.join(ctx.paths.handoffs, file), 'utf8');
  assert.match(text, /^WHAT: .+\nWHY: .+\nFROM: 0to1 connect tailscale\n/);
  assert.match(text, /\n\[server\] curl -fsSL https:\/\/tailscale\.com\/install\.sh \| sh\n/);
  assert.match(text, /\n\[server\] sudo tailscale up\n/);
  assert.match(text, /\n\[server\] sudo tailscale serve --bg 7777\n/);
  assert.ok(!/funnel\s+\d|tailscale funnel [^"]/.test(text.replace('never use "tailscale funnel"', '')));
  assert.match(r.detail, /handoff file/);
  assert.equal(ctx.get('remote.mode'), undefined);
});

test('connect with consent: install, up, serve run in that order, each after its own yes', async () => {
  const ctx = tmpCtx({ interactive: true, answers: { 'Tailscale or an SSH tunnel': 'tailscale', 'Install Tailscale now': true, 'Connect this machine': true, 'Share the dashboard': true } });
  ctx.set('server.port', 8123);
  const m = machine();
  const r = await T.connectTailscale(ctx, m);
  assert.equal(r.status, 'done', ctx.log.lines.join('\n'));
  assert.deepEqual(m.typed, [`sh -c ${T.INSTALL_LINUX}`, 'sudo tailscale up', 'sudo tailscale serve --bg 8123']);
  assert.deepEqual(ctx.asked.filter((a) => /now\?$/.test(a)).length, 3, 'three consent questions');
  assert.equal(ctx.get('remote.url'), `https://${NAME}`);
  assert.ok(ctx.log.lines.some((l) => /personal plan is free/.test(l)), 'it says what Tailscale is and what it costs');
  assert.ok(ctx.log.lines.some((l) => /never uses Funnel/.test(l)));
  assert.ok(ctx.log.lines.some((l) => l.includes('ssh -N -L 8123:127.0.0.1:8123')), 'the SSH tunnel fallback is shown');
});

test('connect: the default answer is no; a "no" runs nothing and prints the commands', async () => {
  const ctx = tmpCtx({ interactive: true });
  const m = machine();
  const r = await T.connectTailscale(ctx, m);
  assert.equal(r.status, 'pending');
  assert.deepEqual(m.typed, []);
  assert.ok(ctx.log.lines.some((l) => l.includes(T.INSTALL_LINUX)));

  const half = tmpCtx({ interactive: true, answers: { 'Share the dashboard': false } });
  const m2 = machine({ installed: true, running: true, servePort: 3000 });
  assert.equal((await T.connectTailscale(half, m2)).status, 'pending');
  assert.deepEqual(m2.typed, []);
  assert.ok(half.log.lines.some((l) => /points to port 3000, but the dashboard uses port 7777/.test(l)));
});

test('connect: the SSH tunnel choice is recorded and installs nothing', async () => {
  const ctx = tmpCtx({ interactive: true, answers: { 'Tailscale or an SSH tunnel': 'ssh-tunnel' } });
  const m = machine();
  const r = await T.connectTailscale(ctx, m);
  assert.equal(r.status, 'done');
  assert.deepEqual(m.typed, []);
  assert.equal(ctx.get('remote.mode'), 'ssh-tunnel');
  assert.equal(ctx.get('remote.url'), undefined);
});

test('connect for the laptop bridge (serve off): install and up only', async () => {
  const ctx = tmpCtx({ interactive: true, answers: { 'Install Tailscale now': true, 'Connect this machine': true } });
  const m = machine();
  const r = await T.connectTailscale(ctx, { ...m, serve: false });
  assert.equal(r.status, 'done');
  assert.deepEqual(m.typed, [`sh -c ${T.INSTALL_LINUX}`, 'sudo tailscale up']);
  assert.equal(ctx.get('remote.mode'), undefined);
});

test('connect on macOS: prints the App Store / Homebrew steps and runs nothing', async () => {
  const ctx = tmpCtx({ interactive: true, platform: 'darwin', answers: { 'Install Tailscale now': true } });
  const m = machine();
  const r = await T.connectTailscale(ctx, { ...m, serve: false });
  assert.equal(r.status, 'pending');
  assert.deepEqual(m.typed, []);
  assert.ok(ctx.log.lines.some((l) => /Mac App Store/.test(l) && /brew install --cask tailscale/.test(l)));
});

test('real processes, fake programs: consent runs exactly "sudo tailscale serve --bg <port>"', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-ts-bin-'));
  const logFile = path.join(dir, 'calls.log');
  const flag = path.join(dir, 'served');
  const script = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  // Shell builtins only: with this PATH no real program can start.
  script('sudo', `echo "sudo $*" >> '${logFile}'\ncase "$*" in "tailscale serve --bg 7777") : > '${flag}' ;; esac\nexit 0`);
  script('tailscale', [
    `echo "tailscale $*" >> '${logFile}'`,
    'case "$*" in',
    '  version) echo 1.99.0 ;;',
    `  "status --json") echo '${STATUS}' ;;`,
    `  "serve status --json") if [ -f '${flag}' ]; then echo '${serveDoc(7777)}'; else echo '{}'; fi ;;`,
    '  *) exit 1 ;;',
    'esac',
  ].join('\n'));
  const oldPath = process.env.PATH;
  process.env.PATH = dir;
  t.after(() => { process.env.PATH = oldPath; });
  const ctx = tmpCtx({ interactive: true, answers: { 'Tailscale or an SSH tunnel': 'tailscale', 'Share the dashboard': true } });
  const r = await T.connectTailscale(ctx); // the real runners, the fake programs
  process.env.PATH = oldPath;
  assert.equal(r.status, 'done', ctx.log.lines.join('\n'));
  const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n');
  assert.deepEqual(calls.filter((c) => c.startsWith('sudo')), ['sudo tailscale serve --bg 7777']);
  assert.ok(calls.every((c) => !/funnel|tailscale up/.test(c)));
  assert.equal(ctx.get('remote.url'), `https://${NAME}`);
});

// ---------- the service of `0to1 connect tailscale` ----------
test('service: runs the guided flow of the bridge module; done only when remote access is ready', async () => {
  const svc = SERVICES.find((s) => s.id === 'tailscale');
  assert.equal(svc.step, 'remote');
  const ctx = tmpCtx();
  ctx.set('machine.kind', 'server');
  const seen = [];
  const deps = { tailscaleConnect: async (_c, opts) => { seen.push(opts); return { status: 'pending', detail: 'the steps are in the handoff file x.txt' }; }, tailscaleSteps: async () => [] };
  const old = process.env.MC_MACHINE;
  delete process.env.MC_MACHINE;
  try {
    assert.deepEqual(await svc.run(ctx, { deps }), { status: 'pending', detail: 'the steps are in the handoff file x.txt' });
    assert.deepEqual(seen, [{ serve: true, where: 'server' }]);

    const sh = (world) => (cmd, args) => {
      const key = args.join(' ');
      if (cmd !== 'tailscale') return { code: 1, stdout: '', stderr: '' };
      if (key === 'status --json') return { code: 0, stdout: world.running ? STATUS : '{"BackendState":"Stopped"}', stderr: '' };
      if (key === 'serve status --json') return { code: 0, stdout: world.port ? serveDoc(world.port) : '{}', stderr: '' };
      return { code: 1, stdout: '', stderr: '' };
    };
    ctx.which = (b) => (b === 'tailscale' ? '/fake/tailscale' : null);
    ctx.sh = sh({ running: true, port: 7777 });
    assert.equal(remoteReady(ctx), true);
    ctx.sh = sh({ running: true, port: 3000 });
    assert.equal(remoteReady(ctx), false, 'serve for another port is not ready');
    ctx.sh = sh({ running: true });
    assert.equal(remoteReady(ctx), false, 'running without serve is not ready on a server');
    ctx.set('remote.mode', 'ssh-tunnel');
    assert.equal(remoteReady(ctx), true, 'the SSH tunnel choice counts');
    ctx.set('remote.mode', '');
    ctx.set('machine.kind', 'laptop');
    assert.equal(remoteReady(ctx), true, 'a laptop needs no shared dashboard');
    ctx.which = () => null;
    assert.equal(remoteReady(ctx), false);
  } finally {
    if (old !== undefined) process.env.MC_MACHINE = old;
  }
});

// ---------- doctor ----------
test('doctor: remote-access rows for a server only', async () => {
  const ctx = tmpCtx();
  const byName = (rows) => Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.deepEqual(remoteDoctor(ctx, { kind: 'laptop', run: machine().run }), []);

  let rows = byName(remoteDoctor(ctx, { kind: 'server', run: machine({ installed: true, running: true, servePort: 7777 }).run }));
  assert.deepEqual([rows['remote: dashboard address'].warn, rows['remote: tailscale'].warn, rows['remote: serve'].warn], [false, false, false]);
  assert.match(rows['remote: serve'].detail, new RegExp(`https://${NAME.replaceAll('.', '\\.')} → port 7777`));

  rows = byName(remoteDoctor(ctx, { kind: 'server', run: machine({ installed: true, running: true, servePort: 3000 }).run }));
  assert.equal(rows['remote: serve'].warn, true);
  assert.match(rows['remote: serve'].detail, /serve points to port 3000, but the dashboard uses port 7777/);
  assert.equal(rows['remote: serve'].fix, 'sudo tailscale serve reset && sudo tailscale serve --bg 7777');

  rows = byName(remoteDoctor(ctx, { kind: 'server', run: machine({ installed: true, running: true, servePort: 7777, funnel: true }).run }));
  assert.equal(rows['remote: funnel'].ok, false, 'Funnel on is a failure');
  assert.equal(rows['remote: funnel'].fix, 'sudo tailscale funnel reset');

  ctx.set('server.bind', '0.0.0.0');
  rows = byName(remoteDoctor(ctx, { kind: 'server', run: machine().run }));
  assert.equal(rows['remote: dashboard address'].warn, true);
  assert.match(rows['remote: dashboard address'].detail, /every network can reach the dashboard, and Tailscale does not run/);
  assert.equal(rows['remote: tailscale'].warn, true);
  assert.equal(rows['remote: tailscale'].fix, '0to1 connect tailscale');
  assert.equal(rows['remote: serve'], undefined);

  ctx.set('server.bind', 'fd7a:115c:a1e0::1');
  rows = byName(remoteDoctor(ctx, { kind: 'server', run: machine({ installed: true, running: true }).run }));
  assert.equal(rows['remote: dashboard address'].warn, false, 'bound to this machine\'s Tailscale address');

  ctx.set('server.bind', '127.0.0.1');
  ctx.set('remote.mode', 'ssh-tunnel');
  rows = byName(remoteDoctor(ctx, { kind: 'server', run: machine().run }));
  assert.equal(rows['remote: tailscale'].warn, false, 'the SSH tunnel is a valid choice');

  const all = await doctor(ctx, { kind: 'server', run: machine().run });
  assert.ok(all.some((r) => r.name === 'remote: tailscale') && all.some((r) => r.name === 'bridge: laptop'));
  assert.ok(all.every((r) => r.ok), 'warnings only: nothing here fails a setup');
});

// ---------- pairing with the tailnet names ----------
test('pair: with Tailscale up it lists the devices by name; a number picks one; the SSH check stays', async () => {
  const m = machine({ installed: true, running: true });
  assert.deepEqual(pairPeers(m.run).map((p) => p.name), ['my-laptop', 'phone']);
  assert.deepEqual(pairPeers(machine().run), []);
  assert.equal(pickPeer(pairPeers(m.run), '1'), 'my-laptop.example-net.ts.net');
  assert.equal(pickPeer(pairPeers(m.run), '9'), null);
  assert.equal(pickPeer(pairPeers(m.run), 'other-host'), null);

  const ctx = tmpCtx({ interactive: true, answers: { 'a number from the list': '1', 'User name on the laptop': 'alex' } });
  const calls = [];
  const run = (argv, o) => { calls.push(argv); return argv[0] === 'tailscale' ? m.run(argv, o) : { code: 0, stdout: argv.at(-1) === 'uname -s' ? 'Darwin\n' : '', stderr: '' }; };
  assert.equal(await command.run(['pair'], ctx, { run }), 0);
  assert.equal(ctx.get('laptop.host'), 'my-laptop.example-net.ts.net');
  assert.ok(ctx.log.lines.some((l) => /1\. my-laptop \(macOS\)/.test(l)));
  assert.ok(ctx.log.lines.some((l) => /2\. phone \(iOS\) · offline/.test(l)));
  assert.ok(!ctx.log.lines.join('\n').includes('fd7a'), 'no addresses are printed');
  assert.deepEqual(calls.find((a) => a[0] === 'ssh'), B.probeArgv({ host: 'my-laptop.example-net.ts.net', user: 'alex' }), 'the SSH check still runs');
  assert.ok(calls.every((a) => a[0] !== 'sudo' && !/tailscale (up|serve|funnel)/.test(a.join(' '))));

  // Without Tailscale the question and the behaviour are the old ones.
  const plain = tmpCtx({ interactive: true, answers: { 'Laptop host name or address': 'laptop.example' } });
  const off = machine();
  assert.equal(await command.run(['pair'], plain, { run: (argv, o) => (argv[0] === 'tailscale' ? off.run(argv, o) : { code: 0, stdout: '', stderr: '' }) }), 0);
  assert.equal(plain.get('laptop.host'), 'laptop.example');
  assert.ok(!plain.log.lines.some((l) => /Devices on your Tailscale network/.test(l)));
});
