// `0to1 deploy` and the "where it runs" question. The `ssh` here is a fake script that records its
// arguments; no test opens a network connection, and nothing runs sudo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeCtx } from '../lib/ctx.mjs';
import deploy, * as D from '../commands/deploy.mjs';
import { WHERE_LINES, DEPLOY_HINT } from '../commands/setup.mjs';
import { sandbox, tmp, REPO } from './helpers.mjs';

const T = D.parseTarget('alex@vps.example');
const BATCH = ['ssh', '-o', 'BatchMode=yes', '-o'];
const FAKE_TOKEN = 'fake-claude-token-for-deploy-test-0001';

const PREREQ_OK = 'os=Linux\narch=x86_64\nid=ubuntu\nlike=debian\nversion=24.04\nnode=v22.14.0\ngit=/usr/bin/git\ntmux=/usr/bin/tmux\nclaude=/usr/local/bin/claude\ndocker=\ncurl=/usr/bin/curl\ntar=/usr/bin/tar\nglibc=2.39\n';
const PREREQ_BARE = 'os=Linux\narch=aarch64\nid=debian\nlike=\nversion=12\nnode=v18.19.0\ngit=\ntmux=\nclaude=\ndocker=\ncurl=/usr/bin/curl\ntar=/usr/bin/tar\nglibc=2.36\n';

// ---------- pure functions ----------
test('target: user@host only; anything a shell could read is refused', () => {
  assert.deepEqual(D.parseTarget('alex@vps.example'), { user: 'alex', host: 'vps.example', target: 'alex@vps.example', port: 22 });
  assert.deepEqual(D.parseTarget('vps', '2222'), { user: '', host: 'vps', target: 'vps', port: 2222 });
  for (const bad of ['', '@host', 'a b@host', 'alex@host;reboot', 'alex@-oProxyCommand=x', 'alex@host name', '$(id)@host', 'alex@host/path']) assert.throws(() => D.parseTarget(bad), /server as user@host|user name/, bad);
  assert.throws(() => D.parseTarget('alex@host', 'x'), /--port/);
  assert.throws(() => D.parseTarget('alex@host', 70000), /--port/);
});

test('ssh command lines: BatchMode probe from the docs, port, tty mode, shell quoting', () => {
  assert.deepEqual(D.probeArgv(T), ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'alex@vps.example', 'true']);
  assert.deepEqual(D.probeArgv(D.parseTarget('alex@vps.example', 2222)).slice(4), ['ConnectTimeout=10', '-p', '2222', 'alex@vps.example', 'true']);
  assert.deepEqual(D.sshArgv(T, 'x', { tty: true }), ['ssh', '-t', '-o', 'ConnectTimeout=10', 'alex@vps.example', 'x']);
  assert.equal(D.sshHint(T, '0to1 setup'), 'ssh -t alex@vps.example 0to1 setup');
  assert.equal(D.sshHint(D.parseTarget('alex@vps.example', 2222), '0to1 setup'), 'ssh -t -p 2222 alex@vps.example 0to1 setup');
  assert.equal(D.shq("O'Brien"), `'O'\\''Brien'`);
  assert.equal(D.remoteSh('echo hi'), `sh -c 'echo hi'`);
  // a quoted word survives a real shell
  const r = spawnSync('/bin/sh', ['-c', `printf %s ${D.shq(`a'b "c" $HOME; rm x`)}`], { encoding: 'utf8' });
  assert.equal(r.stdout, `a'b "c" $HOME; rm x`);
});

test('prerequisites: parse the server report; install commands per OS', () => {
  const ok = D.parsePrereqs(PREREQ_OK);
  assert.deepEqual([ok.os, ok.pm, ok.nodeOk, ok.missing, ok.distro], ['linux', 'apt', true, [], 'ubuntu 24.04']);
  const bare = D.parsePrereqs(PREREQ_BARE);
  assert.deepEqual(bare.missing, ['node', 'git', 'tmux', 'claude'], 'node 18 is too old');
  assert.deepEqual(D.installPlan(bare.missing, 'apt').map((p) => p.command), [
    'curl -fsSL https://deb.nodesource.com/setup_22.x -o nodesource_setup.sh',
    'sudo -E bash nodesource_setup.sh',
    'sudo apt install -y nodejs',
    'sudo apt-get install -y git tmux',
    'curl -fsSL https://claude.ai/install.sh | bash',
  ]);
  assert.deepEqual(D.installPlan(bare.missing, 'apt').map((p) => p.sudo), [false, true, true, true, false]);
  assert.deepEqual(D.installPlan(['node', 'tmux'], 'dnf').map((p) => p.command), [
    'curl -fsSL https://rpm.nodesource.com/setup_22.x -o nodesource_setup.sh', 'sudo bash nodesource_setup.sh', 'sudo yum install -y nodejs', 'sudo dnf install -y tmux',
  ]);
  assert.deepEqual(D.installPlan(['node', 'git'], 'brew').map((p) => p.command), ['brew install node@22', 'brew install git']);
  assert.equal(D.installPlan(['node'], 'other')[0].command, null);
  assert.equal(D.parsePrereqs('os=Darwin\nnode=v22.13.0\ngit=/usr/bin/git\ntmux=/x\nclaude=/y\n').pm, 'brew');
  assert.deepEqual(D.parsePrereqs('os=Linux\nnode=v22.12.9\ngit=/g\ntmux=/t\nclaude=/c\n').missing, ['node']);
  assert.deepEqual([D.glibcOk('2.35'), D.glibcOk('2.39'), D.glibcOk('2.31'), D.glibcOk('')], [true, true, false, false]);
  assert.match(D.PREREQ_SCRIPT, /\$HOME\/\.local\/bin/, 'claude and 0to1 live in ~/.local/bin');
  assert.ok(!/sudo|rm -|\| *(ba)?sh|>/.test(D.PREREQ_SCRIPT.replaceAll('2>/dev/null', '')), 'the check reads only');
});

test('install and setup command lines: a copy of this app over ssh, no secrets, server basics only', () => {
  assert.deepEqual(D.packArgv('/app', { git: true }), ['git', '-C', '/app', 'archive', '--format=tar.gz', 'HEAD']);
  const tar = D.packArgv('/app', { git: false });
  assert.deepEqual([tar[0], tar.slice(-3)], ['tar', ['-C', '/app', '.']]);
  assert.ok(tar.includes('--exclude=./.git') && tar.includes('--exclude=node_modules'));
  const inst = D.installArgv(T);
  assert.deepEqual(inst.slice(0, 4), BATCH);
  assert.match(inst.at(-1), /^sh -c 'set -e; D="\$\(mktemp -d\)"; .*tar -xzf - -C "\$D"; .*bash "\$D\/install\.sh" --from "\$D" --no-setup'$/);
  assert.ok(!/sudo/.test(inst.at(-1)));
  assert.match(D.webInstallArgv(T).at(-1), /curl -fsSL https:\/\/0to1\.space\/install\.sh \| bash -s -- --no-setup/);
  assert.equal(D.setupArgv(T, { name: "Ada O'Neil", timezone: 'Europe/Berlin' }).at(-1),
    D.remoteSh(`PATH="$HOME/.local/bin:$PATH"; MC_MACHINE=server MC_OWNER_NAME='Ada O'\\''Neil' MC_TIMEZONE='Europe/Berlin' 0to1 setup --yes`));
  assert.equal(D.setupArgv(T, {}).at(-1), D.remoteSh('PATH="$HOME/.local/bin:$PATH"; MC_MACHINE=server 0to1 setup --yes'));
  assert.ok(!/TOKEN|KEY|SECRET/.test(D.setupArgv(T, { name: 'Ada', timezone: 'UTC' }).join(' ')), 'no secret variable is ever sent');
  assert.equal(D.validBasics({ name: 'Ada', timezone: 'Europe/Berlin' }), '');
  assert.match(D.validBasics({ name: 'Ada', timezone: 'x; reboot' }), /timezone/);
  assert.match(D.validBasics({ name: 'a\nb' }), /one short line/);
});

test('pairing helpers: one public key line, added once, strict names', (t) => {
  const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTestsOnly000000000000000000000000 deploy@vps';
  assert.equal(D.publicKeyLine(`${key}\n`), key);
  assert.equal(D.publicKeyLine(`${key}\n${key}\n`), null, 'more than one line is refused');
  assert.equal(D.publicKeyLine('command="x" ssh-ed25519 AAAA'), null, 'options before the key are refused');
  assert.equal(D.publicKeyLine('Permission denied'), null);
  const home = tmp();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '.ssh'));
  fs.writeFileSync(path.join(home, '.ssh', 'authorized_keys'), 'ssh-rsa AAAAold me@old');
  assert.equal(D.authorizeKey(key, home), true);
  assert.equal(D.authorizeKey(key, home), false, 'not added twice');
  const file = path.join(home, '.ssh', 'authorized_keys');
  assert.equal(fs.readFileSync(file, 'utf8'), `ssh-rsa AAAAold me@old\n${key}\n`, 'the keys that were there stay');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const pair = D.pairArgv(T, { laptopHost: 'my-laptop.example-net.ts.net', laptopUser: 'ada' }).at(-1);
  assert.match(pair, /StrictHostKeyChecking=accept-new .* ada@my-laptop\.example-net\.ts\.net true; MC_LAPTOP_HOST=my-laptop\.example-net\.ts\.net MC_LAPTOP_USER=ada 0to1 connect laptop --from-env/);
  assert.throws(() => D.pairArgv(T, { laptopHost: 'x;y', laptopUser: 'ada' }));
  assert.match(D.serverKeyArgv(T).at(-1), /ssh-keygen -q -t ed25519 -N "" -f "\$K"/);
});

// ---------- the whole command against a fake ssh ----------
const FAKE_SSH = `#!/usr/bin/env node
// fake ssh for tests: records argv and how many bytes arrived on stdin; answers from files in FAKE_SSH_DIR.
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.FAKE_SSH_DIR;
const argv = process.argv.slice(2);
const cmd = argv.at(-1);
let stdin = Buffer.alloc(0);
try { if (/tar -xzf -/.test(cmd)) stdin = fs.readFileSync(0); } catch {}
if (stdin.length) fs.writeFileSync(path.join(dir, 'stdin.tgz'), stdin);
const env = Object.keys(process.env).filter((k) => /TOKEN|_KEY|SECRET/.test(k));
fs.appendFileSync(path.join(dir, 'calls.log'), JSON.stringify({ argv, stdinBytes: stdin.length, secretEnvNames: env }) + '\\n');
const fail = (process.env.FAKE_SSH_FAIL || '').split(',');
if (cmd === 'true') { if (fail.includes('probe')) { console.error('alex@vps.example: Permission denied (publickey).'); process.exit(255); } process.exit(0); }
if (/uname -s/.test(cmd)) { process.stdout.write(fs.readFileSync(path.join(dir, 'prereq.txt'), 'utf8')); process.exit(0); }
if (/install\\.sh/.test(cmd)) { console.log('REMOTE: installed'); process.exit(fail.includes('install') ? 1 : 0); }
if (/0to1 setup --yes/.test(cmd)) { console.log('REMOTE: setup ran'); process.exit(fail.includes('setup') ? 1 : 0); }
process.exit(0);
`;

function deploySandbox(prereq = PREREQ_OK) {
  const sb = sandbox();
  const dir = path.join(sb.root, 'fake-ssh');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(sb.fakeBin, 'ssh'), FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(sb.fakeBin, 'sudo'), `#!/bin/sh\necho "$*" >> '${path.join(dir, 'sudo.log')}'\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'prereq.txt'), prereq);
  fs.copyFileSync(path.join(REPO, 'install.sh'), path.join(sb.app, 'install.sh'));
  const calls = () => (fs.existsSync(path.join(dir, 'calls.log')) ? fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const run = (args, env = {}) => sb.run(['deploy', ...args], { env: { FAKE_SSH_DIR: dir, MC_MACHINE: 'laptop', CLAUDE_CODE_OAUTH_TOKEN: FAKE_TOKEN, ...env } });
  return { sb, dir, calls, run };
}

test('deploy --yes: probe, check, copy this app, unattended setup, then the hand-over text', async (t) => {
  const d = deploySandbox();
  fs.mkdirSync(d.sb.home, { recursive: true });
  fs.writeFileSync(path.join(d.sb.home, 'config.json'), JSON.stringify({ owner: { name: 'Ada', timezone: 'Europe/Berlin' } }));
  const r = d.run(['alex@vps.example', '--yes']);
  assert.equal(r.code, 0, r.all);
  const calls = d.calls();

  await t.test('four ssh calls in order, all in BatchMode, to the one target', () => {
    assert.equal(calls.length, 4, JSON.stringify(calls.map((c) => c.argv.at(-1).slice(0, 40))));
    assert.deepEqual(calls[0].argv, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'alex@vps.example', 'true']);
    assert.match(calls[1].argv.at(-1), /uname -s/);
    assert.match(calls[2].argv.at(-1), /install\.sh" --from "\$D" --no-setup/);
    assert.equal(calls[3].argv.at(-1), D.setupArgv(T, { name: 'Ada', timezone: 'Europe/Berlin' }).at(-1));
    for (const c of calls) { assert.deepEqual(c.argv.slice(0, 2), ['-o', 'BatchMode=yes']); assert.equal(c.argv.at(-2), 'alex@vps.example'); }
  });

  await t.test('the copy is a tarball of this app, sent on stdin', () => {
    assert.ok(calls[2].stdinBytes > 1000);
    const list = spawnSync('tar', ['-tzf', path.join(d.dir, 'stdin.tgz')], { encoding: 'utf8' }).stdout;
    assert.match(list, /(^|\n)\.\/install\.sh\n/);
    assert.match(list, /(^|\n)\.\/cli\/bin\/0to1\.mjs\n/);
  });

  await t.test('no secret in any argument or in the output; no sudo; the server is saved', () => {
    assert.ok(!JSON.stringify(calls.map((c) => c.argv)).includes(FAKE_TOKEN));
    assert.ok(!r.all.includes(FAKE_TOKEN));
    assert.ok(!/TOKEN|API_KEY/.test(calls.map((c) => c.argv.join(' ')).join('\n')), 'no secret variable name is sent either');
    assert.equal(fs.existsSync(path.join(d.dir, 'sudo.log')), false);
    assert.ok(calls.every((c) => !/sudo/.test(c.argv.join(' '))));
    const cfg = JSON.parse(fs.readFileSync(path.join(d.sb.home, 'config.json'), 'utf8'));
    assert.equal(cfg.deploy.host, 'alex@vps.example');
    assert.equal(cfg.deploy.port, undefined);
  });

  await t.test('the output says how to finish, and never names a key', () => {
    assert.match(r.out, /SSH login works/);
    assert.match(r.out, /REMOTE: installed/);
    assert.match(r.out, /REMOTE: setup ran/);
    assert.match(r.out, /\n {4}ssh -t alex@vps\.example 0to1 setup\n/);
    assert.match(r.out, /typed on the server, hidden/);
    assert.match(r.out, /Tailscale \(free personal plan\) is the recommended way/);
    assert.match(r.out, /ssh -t alex@vps\.example 0to1 connect laptop/);
    assert.match(r.out, /ssh -N -L 7777:127\.0\.0\.1:7777 alex@vps\.example/);
    assert.match(r.out, /docs\/DEPLOY\.md/);
  });
});

test('deploy: no key login → stops after the probe and says what to do', () => {
  const d = deploySandbox();
  const r = d.run(['alex@vps.example', '--yes'], { FAKE_SSH_FAIL: 'probe' });
  assert.equal(r.code, 1);
  assert.equal(d.calls().length, 1);
  assert.match(r.all, /Cannot log in to alex@vps\.example without a password/);
  assert.match(r.all, /ssh-copy-id alex@vps\.example/);
});

test('deploy: missing programs → prints the exact commands for that OS, runs none, installs nothing', () => {
  const d = deploySandbox(PREREQ_BARE);
  const r = d.run(['alex@vps.example', '--yes']);
  assert.equal(r.code, 1);
  assert.equal(d.calls().length, 2, 'probe and check only');
  assert.match(r.all, /The server needs: node, git, tmux, claude/);
  for (const cmd of ['curl -fsSL https://deb.nodesource.com/setup_22.x -o nodesource_setup.sh', 'sudo -E bash nodesource_setup.sh', 'sudo apt install -y nodejs', 'sudo apt-get install -y git tmux', 'curl -fsSL https://claude.ai/install.sh | bash']) assert.ok(r.out.includes(`    ${cmd}\n`), cmd);
  assert.equal(fs.existsSync(path.join(d.dir, 'sudo.log')), false);
});

test('deploy: --port and --from-web; a failed remote setup is not a failed deploy; a failed install is', () => {
  const d = deploySandbox();
  const r = d.run(['alex@vps.example', '--yes', '--port', '2222', '--from-web', '--name', 'Grace'], { FAKE_SSH_FAIL: 'setup' });
  assert.equal(r.code, 0, r.all);
  const calls = d.calls();
  for (const c of calls) assert.deepEqual(c.argv.slice(c.argv.indexOf('-p'), c.argv.indexOf('-p') + 3), ['-p', '2222', 'alex@vps.example']);
  assert.match(calls[2].argv.at(-1), /curl -fsSL https:\/\/0to1\.space\/install\.sh \| bash -s -- --no-setup/);
  assert.equal(calls[2].stdinBytes, 0, 'nothing is copied with --from-web');
  assert.equal(calls[3].argv.at(-1), D.setupArgv(T, { name: 'Grace', timezone: 'UTC' }).at(-1), 'the timezone of this laptop is the default');
  assert.match(r.out, /not complete yet\. That is normal/);
  assert.match(r.out, /ssh -t -p 2222 alex@vps\.example 0to1 setup/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(d.sb.home, 'config.json'), 'utf8')).deploy.port, 2222);

  const bad = deploySandbox();
  const r2 = bad.run(['alex@vps.example', '--yes'], { FAKE_SSH_FAIL: 'install' });
  assert.equal(r2.code, 1);
  assert.equal(bad.calls().length, 3, 'no setup after a failed install');
  assert.match(r2.all, /The install on the server failed/);
});

test('deploy: bad arguments never reach ssh and are not printed back', () => {
  const d = deploySandbox();
  for (const args of [[], ['a@b', 'c@d'], ['alex@host;reboot'], ['alex@vps.example', '--port', 'x'], ['alex@vps.example', `--token=${FAKE_TOKEN}`], ['alex@vps.example', '--timezone', 'x; id']]) {
    const r = d.run(args);
    assert.equal(r.code, 2, args.join(' '));
    assert.ok(!r.all.includes(FAKE_TOKEN));
  }
  assert.equal(d.calls().length, 0);
});

// ---------- interactive paths, in this process, with fake runners ----------
function liveCtx(answers, { app } = {}) {
  const home = tmp();
  const ctx = makeCtx({ home });
  const asked = [];
  Object.assign(ctx, {
    ...(app ? { app } : {}),
    asked,
    isInteractive: () => true,
    confirm: async (label, def) => { asked.push(label); for (const [re, v] of answers) if (re.test(label)) return Array.isArray(v) ? v.shift() : v; return def; },
  });
  return ctx;
}
async function quiet(fn) {
  const lines = [];
  const orig = { log: console.log, error: console.error };
  console.log = (...a) => lines.push(a.join(' '));
  console.error = (...a) => lines.push(a.join(' '));
  try { return { code: await fn(), out: lines.join('\n') }; } finally { Object.assign(console, orig); }
}

test('deploy in a terminal: each install command needs its own yes; a "no" is not run', async () => {
  const ctx = liveCtx([[/sudo -E bash/, false], [/Run on alex@vps\.example/, true], [/Save alex@vps\.example/, false]]);
  let checks = 0;
  const ran = [];
  const run = (argv) => {
    const cmd = argv.at(-1);
    if (argv[0] !== 'ssh') return { code: 127, stdout: '', stderr: '' };
    if (/uname -s/.test(cmd)) return { code: 0, stdout: checks++ ? PREREQ_OK : PREREQ_BARE, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const tty = (argv) => { ran.push(argv); return { code: 0 }; };
  const pipe = async (from, to) => { ran.push(['PIPE', from[0], to.at(-1).slice(0, 12)]); return { code: 0, stage: 'install' }; };
  const r = await quiet(() => deploy.run(['alex@vps.example'], ctx, { run, tty, pipe }));
  assert.equal(r.code, 0, r.out);
  const asked = ctx.asked.filter((a) => /Run on alex@vps\.example/.test(a));
  assert.equal(asked.length, 5, 'one question per command');
  assert.equal(asked.filter((a) => /\(sudo\)/.test(a)).length, 3);
  const installs = ran.filter((a) => a[1] === '-t').map((a) => a.at(-1));
  assert.deepEqual(installs, [
    D.remoteSh('curl -fsSL https://deb.nodesource.com/setup_22.x -o nodesource_setup.sh'),
    D.remoteSh('sudo apt install -y nodejs'),
    D.remoteSh('sudo apt-get install -y git tmux'),
    D.remoteSh('curl -fsSL https://claude.ai/install.sh | bash'),
  ], 'the refused command is missing; the others ran with a terminal (-t)');
  assert.equal(ctx.get('deploy.host'), undefined, 'not saved after a "no"');
  assert.match(r.out, /Tailscale does not run on this laptop yet|When both machines are on Tailscale/);
});

test('deploy in a terminal: pairing needs a yes; it adds the server key here and pairs with the tailnet name', async (t) => {
  const userHome = tmp();
  const oldHome = process.env.HOME;
  process.env.HOME = userHome;
  t.after(() => { process.env.HOME = oldHome; });
  const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTestsOnly000000000000000000000000 alex@vps';
  const status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'my-laptop.example-net.ts.net.' }, Peer: {} });
  const mk = (pairYes) => {
    const ctx = liveCtx([[/Pair the server with this laptop now/, pairYes], [/Save/, true]], { app: REPO });
    const ran = [];
    const run = (argv) => {
      const cmd = argv.join(' ');
      if (cmd === 'tailscale version') return { code: 0, stdout: '1.99.0', stderr: '' };
      if (cmd === 'tailscale status --json') return { code: 0, stdout: status, stderr: '' };
      if (cmd === 'tailscale serve status --json') return { code: 0, stdout: '{}', stderr: '' };
      if (argv[0] !== 'ssh') return { code: 127, stdout: '', stderr: '' };
      if (/uname -s/.test(cmd)) return { code: 0, stdout: PREREQ_OK, stderr: '' };
      if (/ssh-keygen/.test(cmd)) return { code: 0, stdout: `${key}\n`, stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };
    const tty = (argv) => { ran.push(argv.at(-1)); return { code: 0 }; };
    return { ctx, ran, deps: { run, tty, pipe: async () => ({ code: 0, stage: 'install' }) } };
  };
  const auth = path.join(userHome, '.ssh', 'authorized_keys');

  const no = mk(false);
  const r1 = await quiet(() => deploy.run(['alex@vps.example'], no.ctx, no.deps));
  assert.equal(r1.code, 0, r1.out);
  assert.equal(fs.existsSync(auth), false, 'a "no" changes nothing on this laptop');
  assert.ok(!no.ran.some((c) => /connect laptop/.test(c)));
  assert.match(r1.out, /it adds the SSH public key of the server to ~\/\.ssh\/authorized_keys/, 'the question says what pairing does');

  const yes = mk(true);
  const r2 = await quiet(() => deploy.run(['alex@vps.example'], yes.ctx, yes.deps));
  assert.equal(r2.code, 0, r2.out);
  assert.equal(fs.readFileSync(auth, 'utf8'), `${key}\n`);
  const user = os.userInfo().username;
  assert.ok(yes.ran.some((c) => c.includes(`MC_LAPTOP_HOST=my-laptop.example-net.ts.net MC_LAPTOP_USER=${user} 0to1 connect laptop --from-env`)), yes.ran.join('\n'));
  assert.equal(yes.ctx.get('deploy.host'), 'alex@vps.example');
  assert.match(r2.out, /The server is paired with this laptop/);
});

// ---------- step 2: where it runs ----------
test('basics: the two choices have one line each; a laptop gets the deploy hint, a server does not', () => {
  assert.deepEqual(WHERE_LINES.map((l) => l.replace(/^\w+\s+/, '')), ['This laptop — the dashboard runs while this machine is on', 'A server (VPS) — runs 24/7, reach it from your laptop or phone']);
  assert.equal(DEPLOY_HINT, 'Want it on a VPS instead? From this laptop run: 0to1 deploy <user@host>');
  const sb = sandbox();
  const base = ['setup', '--only', 'basics', '--yes'];
  const laptop = sb.run(base, { env: { MC_MACHINE: 'laptop', DISPLAY: ':0' } });
  assert.equal(laptop.code, 0, laptop.all);
  assert.ok(laptop.out.includes(`  ${DEPLOY_HINT}\n`));
  assert.match(laptop.out, /This machine is a laptop/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(sb.home, 'config.json'), 'utf8')).machine.kind, 'laptop');
  const sb2 = sandbox();
  const server = sb2.run(base, { env: { MC_MACHINE: 'server', DISPLAY: ':0' } });
  assert.equal(server.code, 0, server.all);
  assert.ok(!server.out.includes('0to1 deploy'));
  assert.match(server.out, /This machine is a server/);
});
