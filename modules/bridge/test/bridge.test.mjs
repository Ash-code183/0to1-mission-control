import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeCtx } from '../../../cli/lib/ctx.mjs';
import { loadModules } from '../../../cli/lib/manifest.mjs';
import * as B from '../lib/bridge.mjs';
import command, { pairHandoffText } from '../cli.mjs';
import { tick } from '../sync-loop.mjs';
import { doctor } from '../doctor.mjs';
import { setup } from '../setup.mjs';

const L = { host: 'laptop.example', user: 'alex', handoffDir: '~/Desktop/0to1', os: 'darwin', syncIntervalSec: 180 };
const SSH = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'alex@laptop.example'];

function tmpCtx(laptop = { host: L.host, user: L.user }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-bridge-'));
  const ctx = makeCtx({ home });
  const lines = [];
  const f = (...a) => lines.push(a.join(' '));
  ctx.log = { lines, info: f, ok: f, warn: f, err: f, step: f, dim: f };
  for (const [k, v] of Object.entries(laptop)) ctx.set(`laptop.${k}`, v);
  fs.mkdirSync(ctx.paths.handoffs, { recursive: true });
  return ctx;
}

/** Fake runner: records every argv; `answer(argv, remoteCmd)` returns a partial result (default: success). */
function fakeRun(answer = () => ({})) {
  const calls = [];
  const run = (argv, opts = {}) => {
    calls.push({ argv, opts });
    if (argv[0] === 'tar') return B.realRun(argv, opts); // local packing only, no network
    return { code: 0, stdout: '', stderr: '', ...answer(argv, argv.at(-1)) };
  };
  run.calls = calls;
  run.remote = () => calls.filter((c) => c.argv[0] !== 'tar').map((c) => c.argv.at(-1));
  return run;
}
const offline = () => fakeRun(() => ({ code: 255, stderr: 'ssh: connect to host laptop.example port 22: Operation timed out' }));

// ---------- config ----------
test('config: defaults, and strict validation of values that go into command lines', () => {
  assert.deepEqual(B.laptopConfig({}), { host: '', user: '', handoffDir: '~/Desktop/0to1', os: '', syncIntervalSec: 180 });
  assert.equal(B.laptopConfig({ laptop: { handoffDir: '~/x/', syncIntervalSec: 5 } }).handoffDir, '~/x');
  assert.equal(B.laptopConfig({ laptop: { syncIntervalSec: 5 } }).syncIntervalSec, 180, 'too small → default');
  assert.equal(B.laptopConfig({ laptop: { syncIntervalSec: 600 } }).syncIntervalSec, 600);

  assert.deepEqual(B.validateConfig(L), []);
  assert.deepEqual(B.validateConfig({ ...L, user: '', handoffDir: '/srv/handoffs' }), []);
  assert.match(B.validateConfig({ ...L, host: '' })[0], /0to1 bridge pair/);
  for (const host of ['-oProxyCommand=x', 'a b', 'a;b', 'x$(id)', 'a/b']) assert.equal(B.validateConfig({ ...L, host }).length, 1, host);
  for (const user of ['-l', 'a b', 'a;b', 'a@b']) assert.equal(B.validateConfig({ ...L, user }).length, 1, user);
  for (const handoffDir of ['Desktop/x', '~/My Files', '~/a;rm -rf x', '~/a$(id)', "~/a'b", '~/../x', '~/a`b`']) assert.equal(B.validateConfig({ ...L, handoffDir }).length, 1, handoffDir);
  assert.equal(B.validateConfig({ ...L, os: 'windows' }).length, 1);

  assert.equal(B.target(L), 'alex@laptop.example');
  assert.equal(B.target({ ...L, user: '' }), 'laptop.example');
  assert.equal(B.remotePath('~/Desktop/0to1'), '"$HOME/Desktop/0to1"');
  assert.equal(B.remotePath('/srv/h'), "'/srv/h'");
  assert.equal(B.rsyncPath('~/Desktop/0to1'), 'Desktop/0to1');
});

// ---------- command construction ----------
test('ssh and rsync command lines', () => {
  assert.deepEqual(B.probeArgv(L), [...SSH, 'true']);
  assert.deepEqual(B.probeArgv({ ...L, user: '' }), ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'laptop.example', 'true']);
  assert.deepEqual(B.listRemoteArgv(L), [...SSH, 'mkdir -p "$HOME/Desktop/0to1"/done && cd "$HOME/Desktop/0to1" && ls -1 . && echo ---done--- && ls -1 done']);
  assert.deepEqual(B.parseRemoteList('2026-01-02-a.txt\ndone\nnotes.md\n---done---\n2026-01-01-b.txt\n; rm -rf x.txt\n'), { open: ['2026-01-02-a.txt'], done: ['2026-01-01-b.txt'] });

  assert.deepEqual(B.rsyncPushArgv(L, '/h/handoffs/', ['2026-01-02-a.txt', '2026-01-03-b.txt']), [
    'rsync', '-az', '--timeout=20', '-e', 'ssh -o BatchMode=yes -o ConnectTimeout=8',
    '--include=/2026-01-02-a.txt', '--include=/2026-01-03-b.txt', '--exclude=*',
    '/h/handoffs/', 'alex@laptop.example:Desktop/0to1/',
  ]);
  assert.equal(B.rsyncPushArgv(L, '/h', ['a.txt']).some((a) => a.startsWith('--delete')), false, 'the push never deletes on the laptop');
  assert.equal(B.rsyncPushArgv({ ...L, handoffDir: '/srv/h' }, '/h', ['a.txt']).at(-1), 'alex@laptop.example:/srv/h/');

  assert.deepEqual(B.archiveRemoteArgv(L, ['a.txt', "x';id;'.txt", 'b.txt']),
    [...SSH, `cd "$HOME/Desktop/0to1" && mkdir -p done && for f in 'a.txt' 'b.txt'; do [ -f "$f" ] && mv "$f" done/; done; true`]);
});

test('browser and tunnel command lines keep CDP on 127.0.0.1', () => {
  const mac = B.browserStartCommand('darwin');
  assert.match(mac, /Library\/Caches\/ms-playwright\/chromium-\[0-9\]\*\/chrome-mac\*/);
  assert.match(mac, /Google Chrome for Testing/);
  assert.match(mac, /--remote-debugging-port=9222 --remote-debugging-address=127\.0\.0\.1 --user-data-dir="\$HOME\/\.0to1-browser" --no-first-run --no-default-browser-check about:blank/);
  assert.match(mac, /nohup "\$BIN" .* >\/dev\/null 2>&1 &/);
  assert.equal(/--headless/.test(mac), false, 'the browser is visible');
  const linux = B.browserStartCommand('linux');
  assert.match(linux, /\.cache\/ms-playwright/);
  assert.match(linux, /command -v google-chrome \|\| command -v chromium/);
  assert.match(linux, /--remote-debugging-address=127\.0\.0\.1/);
  for (const cmd of [mac, linux]) assert.equal(/0\.0\.0\.0|remote-allow-origins/.test(cmd), false);

  assert.deepEqual(B.tunnelOpenArgv(L, '/h/run/bridge-cdp.sock'), [
    'ssh', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ConnectTimeout=8',
    '-M', '-S', '/h/run/bridge-cdp.sock', '-f', '-N', '-L', '127.0.0.1:19222:127.0.0.1:9222', 'alex@laptop.example',
  ]);
  assert.deepEqual(B.tunnelCloseArgv(L, '/s'), ['ssh', '-S', '/s', '-O', 'exit', 'alex@laptop.example']);
  assert.deepEqual(B.tunnelCheckArgv(L, '/s'), ['ssh', '-S', '/s', '-O', 'check', 'alex@laptop.example']);
  assert.equal(B.browserStopArgv(L).at(-1), "pkill -f '[.]0to1-browser' ; true");
  assert.equal(B.cdpUrl(), 'http://127.0.0.1:19222');
  assert.match(B.portCheckArgv(L).at(-1), /lsof -iTCP:9222 -sTCP:LISTEN/);
});

test('tailscale help: official commands are printed for the server OS, never run', () => {
  const linux = B.tailscaleSteps('linux');
  assert.ok(linux.includes('[this machine] curl -fsSL https://tailscale.com/install.sh | sh'));
  assert.ok(linux.includes('[this machine] sudo tailscale up'));
  assert.match(B.tailscaleSteps('darwin')[0], /brew install --cask tailscale/);
  const text = pairHandoffText(L, 'linux');
  assert.match(text, /^WHAT: .+\nWHY: .+\nFROM: 0to1 bridge pair\n/);
  assert.match(text, /\n\d+\. \[this machine\]\nsudo tailscale up\n/, 'each command is on its own line');
});

// ---------- sync ----------
test('planSync: push open files, pull done markers, archive what the server finished', () => {
  const plan = B.planSync({
    localOpen: ['new.txt', 'kept.txt', 'moved.txt', 'deleted.txt', 'bad name.txt'],
    remote: { open: ['kept.txt', 'finished-here.txt', 'other.txt'], done: ['moved.txt'] },
    pushed: ['kept.txt', 'moved.txt', 'deleted.txt', 'finished-here.txt'],
  });
  assert.deepEqual(plan.push, ['new.txt', 'kept.txt']);
  assert.deepEqual(plan.markDone, ['moved.txt', 'deleted.txt'], 'moved to done/ or deleted on the laptop = done');
  assert.deepEqual(plan.archiveRemote, ['finished-here.txt']);
  assert.deepEqual(plan.skipped, ['bad name.txt']);
  assert.deepEqual(B.planSync({ localOpen: ['a.txt'], remote: { open: [], done: [] }, pushed: [] }).markDone, [], 'a file never pushed is not done');
});

test('sync is a quiet no-op when the laptop is offline', async () => {
  const ctx = tmpCtx();
  fs.writeFileSync(path.join(ctx.paths.handoffs, '2026-01-02-a.txt'), 'WHAT: x\n');
  const run = offline();
  const r = B.syncOnce(ctx.paths, ctx.config, { run });
  assert.deepEqual(r, { status: 'offline' });
  assert.equal(run.calls.length, 1, 'only the connection test ran');
  assert.deepEqual(run.calls[0].argv, [...SSH, 'true']);
  assert.equal(fs.existsSync(B.syncStateFile(ctx.paths)), false);
  assert.deepEqual(fs.readdirSync(ctx.paths.handoffs), ['2026-01-02-a.txt']);

  const printed = [];
  const orig = [console.log, console.error];
  console.log = console.error = (...a) => printed.push(a.join(' '));
  try {
    assert.equal(await command.run(['sync', '--quiet'], ctx, { run: offline() }), 0);
  } finally {
    [console.log, console.error] = orig;
  }
  assert.deepEqual([printed, ctx.log.lines], [[], []], 'no output, exit 0');
  assert.equal(await command.run(['sync'], ctx, { run: offline() }), 0);
  assert.match(ctx.log.lines[0], /offline/);
});

test('sync does nothing without a paired laptop, and refuses unsafe settings', async () => {
  const none = tmpCtx({});
  const run = fakeRun();
  assert.deepEqual(B.syncOnce(none.paths, none.config, { run }), { status: 'unconfigured' });
  assert.equal(run.calls.length, 0);
  assert.equal(await command.run(['sync', '--quiet'], none, { run }), 0);

  const bad = tmpCtx({ host: 'x;reboot' });
  const run2 = fakeRun();
  assert.equal(B.syncOnce(bad.paths, bad.config, { run: run2 }).status, 'invalid');
  assert.equal(await command.run(['sync'], bad, { run: run2 }), 1);
  assert.equal(run2.calls.length, 0, 'no command is built from an unsafe value');
});

test('sync online: pushes open handoffs, moves done ones, archives finished ones on the laptop', () => {
  const ctx = tmpCtx();
  const h = ctx.paths.handoffs;
  for (const f of ['2026-01-01-new.txt', '2026-01-02-moved.txt', '2026-01-03-deleted.txt']) fs.writeFileSync(path.join(h, f), 'WHAT: x\n');
  fs.mkdirSync(ctx.paths.state, { recursive: true });
  fs.writeFileSync(B.syncStateFile(ctx.paths), JSON.stringify({ target: 'alex@laptop.example', dir: '~/Desktop/0to1', pushed: ['2026-01-02-moved.txt', '2026-01-03-deleted.txt', '2026-01-04-finished.txt'] }));
  const run = fakeRun((argv, cmd) => (/ls -1 \./.test(cmd) ? { stdout: '2026-01-04-finished.txt\ndone\n---done---\n2026-01-02-moved.txt\n' } : {}));

  const r = B.syncOnce(ctx.paths, ctx.config, { run, now: new Date('2026-01-05T00:00:00Z') });
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.pushed, ['2026-01-01-new.txt']);
  assert.deepEqual(r.done, ['2026-01-02-moved.txt', '2026-01-03-deleted.txt']);
  assert.deepEqual(r.archived, ['2026-01-04-finished.txt']);
  assert.deepEqual(fs.readdirSync(h).sort(), ['2026-01-01-new.txt', 'done']);
  assert.deepEqual(fs.readdirSync(path.join(h, 'done')).sort(), ['2026-01-02-moved.txt', '2026-01-03-deleted.txt']);
  const rsync = run.calls.find((c) => c.argv[0] === 'rsync').argv;
  assert.deepEqual(rsync.filter((a) => a.startsWith('--include')), ['--include=/2026-01-01-new.txt']);
  assert.deepEqual(JSON.parse(fs.readFileSync(B.syncStateFile(ctx.paths), 'utf8')), { target: 'alex@laptop.example', dir: '~/Desktop/0to1', pushed: ['2026-01-01-new.txt'], lastSync: '2026-01-05T00:00:00.000Z' });

  const fail = fakeRun((argv) => (argv[0] === 'rsync' ? { code: 12, stderr: 'rsync error: broken pipe' } : { stdout: '2026-01-01-new.txt\n---done---\n' }));
  const e = B.syncOnce(ctx.paths, ctx.config, { run: fail });
  assert.equal(e.status, 'error');
  assert.match(e.detail, /rsync failed: rsync error/);

  // A new laptop folder: the old "pushed" list must not turn missing files into done files.
  ctx.set('laptop.handoffDir', '~/Documents/handoffs');
  const moved = B.syncOnce(ctx.paths, ctx.config, { run: fakeRun(() => ({ stdout: '---done---\n' })) });
  assert.deepEqual([moved.status, moved.done, moved.pushed], ['ok', [], ['2026-01-01-new.txt']]);
  assert.ok(fs.existsSync(path.join(h, '2026-01-01-new.txt')));
});

test('sync loop: waits longer while the laptop is offline, logs a state once', () => {
  assert.equal(B.nextDelayMs({ status: 'ok', baseSec: 180 }), 180_000);
  assert.equal(B.nextDelayMs({ status: 'offline', baseSec: 180, prevMs: 0 }), 360_000);
  assert.equal(B.nextDelayMs({ status: 'offline', baseSec: 180, prevMs: 360_000 }), 720_000);
  assert.equal(B.nextDelayMs({ status: 'offline', baseSec: 180, prevMs: 720_000 }), 900_000, 'at most 15 minutes');
  assert.equal(B.nextDelayMs({ status: 'unconfigured' }), 600_000);

  const ctx = tmpCtx();
  const logs = [];
  let prev = tick(ctx, { run: offline(), log: (l) => logs.push(l) });
  assert.deepEqual([prev.status, prev.delayMs], ['offline', 360_000]);
  prev = tick(ctx, { run: offline(), prev, log: (l) => logs.push(l) });
  assert.deepEqual([prev.status, prev.delayMs, logs.length], ['offline', 720_000, 1]);
  prev = tick(ctx, { run: fakeRun(() => ({ stdout: '---done---\n' })), prev, log: (l) => logs.push(l) });
  assert.deepEqual([prev.status, prev.delayMs], ['ok', 180_000]);
  assert.match(logs[1], /laptop online/);
});

// ---------- browser ----------
test('browser open: starts Chrome, opens the tunnel, prints the CDP address; close tears both down', async () => {
  const ctx = tmpCtx({ host: L.host, user: L.user, os: 'darwin' });
  let listening = false;
  const run = fakeRun((argv, cmd) => {
    if (/lsof -iTCP/.test(cmd)) return { stdout: listening ? 'LISTEN\n' : 'FREE\n' };
    if (/nohup "\$BIN"/.test(cmd)) { listening = true; return { stdout: 'STARTED\n' }; }
    if (argv.includes('-O') && argv.includes('check')) return { code: 255 };
    if (argv.includes('-M')) { fs.mkdirSync(ctx.paths.run, { recursive: true }); fs.writeFileSync(B.controlSocket(ctx.paths), ''); }
    return {};
  });
  assert.equal(await command.run(['browser', 'open'], ctx, { run, sleep: () => {} }), 0);
  const tunnel = run.calls.find((c) => c.argv.includes('-M')).argv;
  assert.equal(tunnel[tunnel.indexOf('-L') + 1], '127.0.0.1:19222:127.0.0.1:9222');
  assert.equal(tunnel[tunnel.indexOf('-S') + 1], path.join(ctx.paths.run, 'bridge-cdp.sock'));
  assert.ok(ctx.log.lines.some((l) => l.includes('http://127.0.0.1:19222')));
  assert.equal(JSON.parse(fs.readFileSync(B.browserStateFile(ctx.paths), 'utf8')).started, true);
  const order = run.remote();
  assert.ok(order.findIndex((c) => /nohup/.test(c)) < run.calls.findIndex((c) => c.argv.includes('-M')), 'browser first, then tunnel');

  const close = fakeRun();
  assert.equal(await command.run(['browser', 'close'], ctx, { run: close }), 0);
  assert.deepEqual(close.calls[0].argv, ['ssh', '-S', path.join(ctx.paths.run, 'bridge-cdp.sock'), '-O', 'exit', 'alex@laptop.example']);
  assert.ok(close.remote().includes("pkill -f '[.]0to1-browser' ; true"));
  assert.equal(fs.existsSync(B.browserStateFile(ctx.paths)), false);
  assert.equal(fs.existsSync(B.controlSocket(ctx.paths)), false);
});

test('browser open: refuses a port that another program uses, and an offline laptop', async () => {
  const ctx = tmpCtx({ host: L.host, user: L.user, os: 'darwin' });
  const busy = fakeRun((argv, cmd) => (/lsof -iTCP/.test(cmd) ? { stdout: 'LISTEN\n' } : argv.includes('check') ? { code: 255 } : {}));
  assert.equal(await command.run(['browser', 'open'], ctx, { run: busy, sleep: () => {} }), 1);
  assert.equal(busy.calls.some((c) => /nohup|pkill/.test(c.argv.at(-1)) || c.argv.includes('-M')), false, 'nothing started, nothing stopped');
  assert.ok(ctx.log.lines.some((l) => /did not start it/.test(l)));

  const off = offline();
  assert.equal(await command.run(['browser', 'open'], ctx, { run: off, sleep: () => {} }), 1);
  assert.equal(off.calls.length, 1);

  const noChrome = fakeRun((argv, cmd) => (/lsof/.test(cmd) ? { stdout: 'FREE\n' } : /nohup/.test(cmd) ? { code: 3, stdout: 'NO_BROWSER\n' } : argv.includes('check') ? { code: 255 } : {}));
  assert.equal(await command.run(['browser', 'open'], ctx, { run: noChrome, sleep: () => {} }), 1);
  assert.ok(ctx.log.lines.some((l) => /npx playwright install chromium/.test(l)));
  assert.equal(noChrome.calls.some((c) => /playwright install/.test(c.argv.at(-1))), false, 'the install command is printed, not run');
});

test('browser close does not stop a browser this tool did not start', async () => {
  const ctx = tmpCtx();
  const run = fakeRun();
  assert.equal(await command.run(['browser', 'close'], ctx, { run }), 0);
  assert.equal(run.calls.some((c) => /pkill/.test(c.argv.at(-1))), false);
});

// ---------- rules sync ----------
test('rules-sync: backup first, then copy, add the block once, check every file', async () => {
  const ctx = tmpCtx();
  const pb = path.join(ctx.paths.root, 'playbook');
  fs.mkdirSync(path.join(pb, 'rules'), { recursive: true });
  fs.writeFileSync(path.join(pb, 'CLAUDE.md'), '# playbook\n');
  fs.writeFileSync(path.join(pb, 'rules', 'laptop.md'), '# laptop\n');
  fs.writeFileSync(path.join(pb, 'rules', '0to1-style.md'), '# style\n');
  const files = B.rulesFiles(pb);
  assert.deepEqual(files.map((f) => f.rel), ['0to1-playbook/CLAUDE.md', 'rules/0to1-style.md', 'rules/0to1-laptop.md']);

  let unpacked = null;
  const hashes = () => files.map((f) => `${B.sha256(fs.readFileSync(f.src))}  ${f.rel}`).join('\n');
  const run = fakeRun((argv, cmd) => {
    if (/backups\/0to1-rules/.test(cmd)) return { stdout: '~/.claude/backups/0to1-rules-20260105-000000\n' };
    if (/tar xzf/.test(cmd)) { unpacked = run.calls.at(-1).opts.input; return {}; }
    if (/shasum/.test(cmd)) return { stdout: hashes() };
    return {};
  });
  assert.equal(await command.run(['rules-sync', '--yes'], ctx, { run }), 0);
  const remote = run.remote();
  const iBackup = remote.findIndex((c) => /backups\/0to1-rules/.test(c));
  const iUnpack = remote.findIndex((c) => /tar xzf - -C "\$HOME\/\.claude"/.test(c));
  const iBlock = remote.findIndex((c) => /0to1:playbook:start/.test(c));
  assert.ok(iBackup > 0 && iBackup < iUnpack && iUnpack < iBlock, 'probe, backup, copy, block');
  assert.match(remote[iBlock], /grep -q '0to1:playbook:start' "\$F" \|\| printf/, 'the block is added only when it is missing');
  assert.equal(remote.some((c) => /rm |> ?"\$HOME\/\.claude\/CLAUDE\.md"/.test(c)), false, 'the laptop CLAUDE.md is never replaced');
  assert.ok(Buffer.isBuffer(unpacked) && unpacked.length > 20);
  const list = B.realRun(['tar', 'tzf', '-'], { input: unpacked }).stdout.trim().split('\n').sort();
  assert.deepEqual(list, ['0to1-playbook/CLAUDE.md', 'rules/0to1-laptop.md', 'rules/0to1-style.md']);

  const noBackup = fakeRun((argv, cmd) => (/backups\/0to1-rules/.test(cmd) ? { code: 1, stderr: 'disk full' } : {}));
  assert.equal(await command.run(['rules-sync', '--yes'], ctx, { run: noBackup }), 1);
  assert.equal(noBackup.remote().some((c) => /tar xzf/.test(c)), false, 'no backup, no copy');

  const mismatch = fakeRun((argv, cmd) => (/shasum/.test(cmd) ? { stdout: `${'0'.repeat(64)}  0to1-playbook/CLAUDE.md\n` } : {}));
  assert.equal(await command.run(['rules-sync', '--yes'], ctx, { run: mismatch }), 1);
  assert.equal(await command.run(['rules-sync', '--yes'], ctx, { run: offline() }), 1);
  assert.deepEqual(B.parseHashes(`${'a'.repeat(64)}  rules/x.md\n${'b'.repeat(64)} *y.md\njunk`), { 'rules/x.md': 'a'.repeat(64), 'y.md': 'b'.repeat(64) });
});

// ---------- pair, status, doctor, manifest ----------
test('pair: saves the settings, tests ssh, never runs sudo or an installer', async () => {
  const ctx = tmpCtx({});
  const env = { MC_NONINTERACTIVE: '1', MC_LAPTOP_HOST: 'laptop.example', MC_LAPTOP_USER: 'alex' };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    const run = fakeRun((argv, cmd) => (cmd === 'uname -s' ? { stdout: 'Darwin\n' } : {}));
    assert.equal(await command.run(['pair'], ctx, { run }), 0);
    assert.deepEqual([ctx.get('laptop.host'), ctx.get('laptop.user'), ctx.get('laptop.handoffDir'), ctx.get('laptop.os')], ['laptop.example', 'alex', '~/Desktop/0to1', 'darwin']);
    assert.deepEqual(run.calls[0].argv, [...SSH, 'true']);

    const off = offline();
    assert.equal(await command.run(['pair', '--handoff'], ctx, { run: off }), 1);
    assert.equal(off.calls.length, 1);
    assert.equal(off.calls.some((c) => /sudo|tailscale|install\.sh/.test(c.argv.join(' '))), false);
    assert.ok(ctx.log.lines.some((l) => /sudo tailscale up/.test(l)), 'the commands are printed for the user');
    assert.ok(ctx.log.lines.some((l) => /ssh-copy-id alex@laptop\.example/.test(l)));
    const handoff = fs.readdirSync(ctx.paths.handoffs).find((f) => /^\d{4}-\d{2}-\d{2}-bridge-pair\.txt$/.test(f));
    assert.ok(handoff, 'the steps are also written as a handoff');
    assert.match(fs.readFileSync(path.join(ctx.paths.handoffs, handoff), 'utf8'), /^WHAT: /);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('status, setup and doctor work offline and without a laptop', async () => {
  const none = tmpCtx({});
  assert.equal(await command.run(['status'], none, { run: fakeRun() }), 0);
  assert.match(none.log.lines[0], /0to1 bridge pair/);
  assert.deepEqual(await setup(none), { paired: false });
  const rows = await doctor(none, { run: fakeRun() });
  assert.ok(rows.every((r) => /^(bridge|remote): /.test(r.name)), 'bridge rows, and on a server the remote-access rows');
  assert.equal(rows.at(-1).fix, '0to1 bridge pair');

  const ctx = tmpCtx();
  assert.equal(await command.run(['status'], ctx, { run: offline() }), 0);
  assert.ok(ctx.log.lines.some((l) => /offline/.test(l)));
  const off = await doctor(ctx, { run: offline() });
  const conn = off.find((r) => r.name === 'bridge: connection');
  assert.deepEqual([conn.ok, conn.warn], [true, true], 'an offline laptop is a warning, not a failure');
  assert.deepEqual(await setup(ctx), { paired: true });
  assert.equal(await command.run(['nonsense'], ctx, { run: fakeRun() }), 2);
});

test('manifest: off by default, order 70, sync service, laptop rule for agents', () => {
  const m = loadModules().find((x) => x.id === 'bridge');
  assert.deepEqual([m.default, m.order], [false, 70]);
  assert.deepEqual(m.services, [{ name: 'sync', exec: ['node', 'sync-loop.mjs'], cwd: '.', envScopes: [] }]);
  assert.deepEqual(m.commands, ['cli.mjs']);
  const rule = fs.readFileSync(path.join(m.dir, 'claude', 'rules', 'laptop.md'), 'utf8');
  assert.match(rule, /0to1 bridge browser close/);
  assert.match(rule, /Never expose CDP beyond `127\.0\.0\.1`/);
});
