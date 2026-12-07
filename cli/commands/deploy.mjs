// `0to1 deploy <user@host>` — run on your laptop: install Mission Control on a server (VPS) over SSH.
//
// What it does, in order:
//   1. ssh -o BatchMode=yes <host> true          (key login works)
//   2. checks node >= 22.13, git, tmux and claude on the server; prints the install commands for
//      its OS. It runs one only after you say yes to that command in a terminal.
//   3. copies THIS app to the server (tar | ssh) and runs its install.sh there, or with --from-web
//      runs the public installer. No GitHub access is needed for the copy.
//   4. runs `0to1 setup --yes` there with the non-secret basics (machine, name, timezone).
//   5. tells you how to finish: keys and the Claude token are typed on the server, hidden.
//
// Secrets never travel through this command: not in an argument, not in the environment it sends,
// not in its output. Every command line comes from a pure function below (tested with a fake ssh).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { log, color } from '../lib/log.mjs';
import { parseFlags } from './lib/args.mjs';
import { nodeOk, packageManager } from './lib/prereqs.mjs';
import { moduleExport } from './lib/apply.mjs';

export const WEB_INSTALLER = 'https://0to1.space/install.sh';
export const REMOTE_PATH = 'PATH="$HOME/.local/bin:$PATH"'; // install.sh links the command there; an ssh command has no login PATH
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const USER_RE = /^[A-Za-z_][A-Za-z0-9._-]*$/;

// ---------- pure: targets and command lines ----------
/** One word for a POSIX shell. */
export function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}
/** Run a script with sh on the server, whatever the login shell there is. */
export const remoteSh = (script) => `sh -c ${shq(script)}`;

/** "alex@vps.example" → { user, host, target, port }. Throws a sentence for the user. The value goes into ssh command lines, so the rules are strict. */
export function parseTarget(text, port = 22) {
  const s = String(text ?? '').trim();
  const at = s.lastIndexOf('@');
  const user = at > 0 ? s.slice(0, at) : '';
  const host = at >= 0 ? s.slice(at + 1) : s;
  if (!host || !HOST_RE.test(host)) throw new Error('Give the server as user@host. The host is a name or an address (letters, numbers, dots, hyphens).');
  if (at === 0 || (user && !USER_RE.test(user))) throw new Error('The user name before @ is not valid.');
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('--port needs a number from 1 to 65535.');
  return { user, host, target: user ? `${user}@${host}` : host, port: p };
}

/** ssh options. tty: the user's terminal is passed through (sudo password); else BatchMode (never asks). */
export function sshArgv(t, remoteCmd, { tty = false, timeout = 10 } = {}) {
  return ['ssh', ...(tty ? ['-t'] : ['-o', 'BatchMode=yes']), '-o', `ConnectTimeout=${timeout}`, ...(t.port !== 22 ? ['-p', String(t.port)] : []), t.target, remoteCmd];
}
/** What the user types for an interactive command on the server. */
export function sshHint(t, remoteCmd) {
  return ['ssh', '-t', ...(t.port !== 22 ? ['-p', String(t.port)] : []), t.target, remoteCmd].join(' ');
}
export const probeArgv = (t) => sshArgv(t, 'true');

/** Prints key=value lines about the server. Reads only. */
export const PREREQ_SCRIPT = [
  REMOTE_PATH,
  'echo "os=$(uname -s)"',
  'echo "arch=$(uname -m)"',
  '[ -r /etc/os-release ] && . /etc/os-release',
  'echo "id=${ID:-}"',
  'echo "like=${ID_LIKE:-}"',
  'echo "version=${VERSION_ID:-}"',
  'echo "node=$(node --version 2>/dev/null)"',
  'for b in git tmux claude docker curl tar; do echo "$b=$(command -v $b 2>/dev/null)"; done',
  'echo "glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | cut -d" " -f2)"',
].join('; ');
export const prereqArgv = (t) => sshArgv(t, remoteSh(PREREQ_SCRIPT), { timeout: 15 });

const verNum = (v) => String(v ?? '').split('.').map((n) => Number(n) || 0);
/** glibc 2.35 or newer (Ubuntu 22.04+, Debian 12+). Some native tools need it; Docker is the way round. */
export const glibcOk = (v) => { const [a, b] = verNum(v); return a > 2 || (a === 2 && b >= 35); };

/** Output of PREREQ_SCRIPT → { os, arch, pm, distro, node, nodeOk, git, tmux, claude, docker, curl, tar, glibc, missing } */
export function parsePrereqs(stdout) {
  const kv = {};
  for (const line of String(stdout).split('\n')) {
    const m = /^([a-z]+)=(.*)$/.exec(line.trim());
    if (m) kv[m[1]] = m[2].trim();
  }
  const osName = /darwin/i.test(kv.os ?? '') ? 'darwin' : /linux/i.test(kv.os ?? '') ? 'linux' : (kv.os ?? '').toLowerCase();
  const node = (kv.node ?? '').replace(/^v/, '');
  const okNode = /^\d+\.\d+/.test(node) && nodeOk(node);
  const pre = {
    os: osName, arch: kv.arch ?? '', distro: [kv.id, kv.version].filter(Boolean).join(' '),
    pm: packageManager(osName === 'darwin' ? 'darwin' : 'linux', `ID=${kv.id ?? ''}\nID_LIKE=${kv.like ?? ''}`),
    node, nodeOk: okNode, git: !!kv.git, tmux: !!kv.tmux, claude: !!kv.claude, docker: !!kv.docker, curl: !!kv.curl, tar: !!kv.tar, glibc: kv.glibc ?? '',
  };
  pre.missing = [!okNode && 'node', !pre.git && 'git', !pre.tmux && 'tmux', !pre.claude && 'claude'].filter(Boolean);
  return pre;
}

/**
 * The install commands for what is missing, for the server's OS. → [{ what, command, sudo }]
 * command null = no exact command for this OS (what holds the instruction).
 * Node.js: NodeSource (https://github.com/nodesource/distributions) puts it in /usr/bin, where an ssh command finds it.
 */
export function installPlan(missing, pm) {
  const plan = [];
  const add = (what, command) => plan.push({ what, command, sudo: /(^|[\s|;&])sudo\s/.test(command ?? '') });
  if (missing.includes('node')) {
    if (pm === 'apt') {
      add('Node.js 22: get the NodeSource setup script', 'curl -fsSL https://deb.nodesource.com/setup_22.x -o nodesource_setup.sh');
      add('Node.js 22: add the package source', 'sudo -E bash nodesource_setup.sh');
      add('Node.js 22: install', 'sudo apt install -y nodejs');
    } else if (pm === 'dnf') {
      add('Node.js 22: get the NodeSource setup script', 'curl -fsSL https://rpm.nodesource.com/setup_22.x -o nodesource_setup.sh');
      add('Node.js 22: add the package source', 'sudo bash nodesource_setup.sh');
      add('Node.js 22: install', 'sudo yum install -y nodejs');
    } else if (pm === 'brew') add('Node.js 22', 'brew install node@22');
    else add('Node.js 22.13 or newer: install it from https://nodejs.org/en/download', null);
  }
  const pkgs = ['git', 'tmux'].filter((b) => missing.includes(b));
  if (pkgs.length) {
    const cmd = { apt: `sudo apt-get install -y ${pkgs.join(' ')}`, dnf: `sudo dnf install -y ${pkgs.join(' ')}`, pacman: `sudo pacman -S --noconfirm ${pkgs.join(' ')}`, brew: `brew install ${pkgs.join(' ')}` }[pm];
    add(cmd ? pkgs.join(' and ') : `${pkgs.join(' and ')}: install with the package manager of the server`, cmd ?? null);
  }
  if (missing.includes('claude')) add('Claude Code', 'curl -fsSL https://claude.ai/install.sh | bash');
  return plan;
}

/** Pack the app as tar.gz on stdout. A git checkout packs the committed files; any other folder packs what is there. */
export function packArgv(appDir, { git = fs.existsSync(path.join(appDir, '.git')) } = {}) {
  if (git) return ['git', '-C', appDir, 'archive', '--format=tar.gz', 'HEAD'];
  return ['tar', '-czf', '-', '--exclude=./.git', '--exclude=node_modules', '--exclude=./.build', '--exclude=./engine/dist', '-C', appDir, '.'];
}

/** Server side of the copy: unpack stdin into a temp folder, run the installer from it, remove the folder. */
export const UNPACK_SCRIPT = 'set -e; D="$(mktemp -d)"; trap "rm -rf $D" EXIT; tar -xzf - -C "$D"; [ -f "$D/install.sh" ] || { echo "the copy is incomplete" >&2; exit 1; }; MC_NONINTERACTIVE=1 bash "$D/install.sh" --from "$D" --no-setup';
export const installArgv = (t) => sshArgv(t, remoteSh(UNPACK_SCRIPT), { timeout: 20 });
export const webInstallArgv = (t) => sshArgv(t, remoteSh(`set -e; curl -fsSL ${WEB_INSTALLER} | bash -s -- --no-setup`), { timeout: 20 });

/** The unattended setup on the server. Only non-secret basics go along. */
export function setupArgv(t, { name = '', timezone = '' } = {}) {
  const env = ['MC_MACHINE=server', name && `MC_OWNER_NAME=${shq(name)}`, timezone && `MC_TIMEZONE=${shq(timezone)}`].filter(Boolean).join(' ');
  return sshArgv(t, remoteSh(`${REMOTE_PATH}; ${env} 0to1 setup --yes`), { timeout: 20 });
}
export function validBasics({ name = '', timezone = '' }) {
  if (/[\r\n\0]/.test(name) || name.length > 80) return 'The name must be one short line.';
  if (timezone && !/^[A-Za-z0-9_+\-/]{1,64}$/.test(timezone)) return 'The timezone looks wrong. Example: Europe/Berlin';
  return '';
}

// ---------- pure: bridge pairing ----------
/** Print the server's public key; make one when it has none. */
export const serverKeyArgv = (t) => sshArgv(t, remoteSh('set -e; K="$HOME/.ssh/id_ed25519"; [ -f "$K.pub" ] || { mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"; ssh-keygen -q -t ed25519 -N "" -f "$K"; }; cat "$K.pub"'));
/** One public key line, or null when the text is anything else. */
export function publicKeyLine(text) {
  const lines = String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length === 1 && /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-[a-z0-9-]+) [A-Za-z0-9+/]+=*( [\x20-\x7e]*)?$/.test(lines[0]) ? lines[0] : null;
}
/** Add the key to authorized_keys once. → true when it was added. */
export function authorizeKey(line, home = os.homedir()) {
  const dir = path.join(home, '.ssh');
  const file = path.join(dir, 'authorized_keys');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const key = line.split(' ').slice(0, 2).join(' ');
  if (cur.split('\n').some((l) => l.includes(key))) return false;
  fs.writeFileSync(file, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${line}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return true;
}
/** On the server: learn the laptop's host key on first contact, then pair the bridge with the laptop's name. */
export function pairArgv(t, { laptopHost, laptopUser }) {
  if (!HOST_RE.test(laptopHost) || !USER_RE.test(laptopUser)) throw new Error('The laptop name or user name is not valid.');
  const laptop = `${laptopUser}@${laptopHost}`;
  return sshArgv(t, remoteSh(`${REMOTE_PATH}; ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=8 ${laptop} true; MC_LAPTOP_HOST=${laptopHost} MC_LAPTOP_USER=${laptopUser} 0to1 connect laptop --from-env`), { timeout: 20 });
}

function localTimezone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
}

// ---------- running things ----------
function realRun(argv, { timeoutMs = 60_000 } = {}) {
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
  return { code: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error?.message || '') };
}
/** In the user's terminal: they see the output and can type (sudo password). */
function realTty(argv) {
  const r = spawnSync(argv[0], argv.slice(1), { stdio: 'inherit' });
  return { code: r.status ?? (r.error ? 127 : 1) };
}
/** `from | to` without a shell. → Promise<{ code, stage }> (stage names the side that failed). */
function realPipe(from, to) {
  return new Promise((resolve) => {
    const a = spawn(from[0], from.slice(1), { stdio: ['ignore', 'pipe', 'inherit'] });
    const b = spawn(to[0], to.slice(1), { stdio: ['pipe', 'inherit', 'inherit'] });
    let ac = null;
    let bc = null;
    const end = () => { if (ac !== null && bc !== null) resolve(ac !== 0 ? { code: ac, stage: 'pack' } : { code: bc, stage: 'install' }); };
    a.stdout.pipe(b.stdin);
    b.stdin.on('error', () => {}); // the far side closed early; its exit code tells the story
    a.on('error', () => { ac = 127; b.stdin.end(); end(); });
    b.on('error', () => { bc = 127; end(); });
    a.on('close', (c) => { ac = c ?? 1; end(); });
    b.on('close', (c) => { bc = c ?? 1; end(); });
  });
}

async function prerequisites(ctx, t, { run, tty, live }) {
  const read = () => {
    const r = run(prereqArgv(t), { timeoutMs: 30_000 });
    return r.code === 0 ? parsePrereqs(r.stdout) : null;
  };
  let pre = read();
  if (!pre) { log.err('Could not read the server. Try: ' + sshHint(t, 'uname -a')); return null; }
  log.ok(`Server: ${pre.os || 'unknown system'} ${pre.arch}${pre.distro ? `, ${pre.distro}` : ''}`);
  if (pre.os !== 'linux' && pre.os !== 'darwin') { log.err('Mission Control runs on Linux and macOS only.'); return null; }
  if (!pre.missing.length) { log.ok('Server has node, git, tmux and claude.'); return pre; }

  const plan = installPlan(pre.missing, pre.pm);
  log.warn(`The server needs: ${pre.missing.join(', ')}.`);
  for (const p of plan) console.log(p.command ? `    ${p.command}` : `    ${p.what}`);
  if (!live) {
    console.log(`  Run these commands on the server (${sshHint(t, '').trim()}), then run this deploy again.`);
    return null;
  }
  console.log('  This command can run them on the server for you. It asks before each one.');
  for (const p of plan) {
    if (!p.command) { log.warn(p.what); continue; }
    if (!(await ctx.confirm(`  Run on ${t.target}${p.sudo ? ' (sudo)' : ''}: ${p.command} ?`, false))) { log.dim('  Not run.'); continue; }
    const r = tty(sshArgv(t, remoteSh(p.command), { tty: true }));
    if (r.code !== 0) log.warn(`That command ended with exit ${r.code}.`);
  }
  pre = read();
  if (!pre || pre.missing.length) {
    log.err(`The server still needs: ${pre ? pre.missing.join(', ') : 'a working SSH login'}. Install it, then run this deploy again.`);
    return null;
  }
  log.ok('Server has node, git, tmux and claude.');
  return pre;
}

async function offerPairing(ctx, t, { run, tty, live }) {
  console.log(`\n${color.bold('Laptop bridge')}`);
  console.log('  The server sends handoff files to this laptop and can use a browser here that you watch.');
  console.log('  For that the server must reach this laptop. Tailscale (free personal plan) is the recommended way.');
  const manual = () => {
    console.log('  When both machines are on Tailscale, pair them from the server:');
    console.log(`    ${sshHint(t, '0to1 connect tailscale')}`);
    console.log(`    ${sshHint(t, '0to1 connect laptop')}`);
  };
  const detect = await moduleExport(ctx, 'bridge', 'lib/tailscale.mjs', 'detect');
  const ts = detect ? detect((argv, o) => run(argv, o)) : null;
  let user = '';
  try { user = os.userInfo().username; } catch { /* no passwd entry */ }
  if (!live || !ts?.running || !ts.dnsName || !USER_RE.test(user)) {
    if (ts && !ts.running) console.log('  Tailscale does not run on this laptop yet. Install it from https://tailscale.com/download and sign in.');
    manual();
    return;
  }
  console.log(`  This laptop is ${ts.dnsName} on your Tailscale network.`);
  console.log('  Pairing does two things: it adds the SSH public key of the server to ~/.ssh/authorized_keys on this laptop,');
  console.log('  and it runs "0to1 connect laptop" on the server. The server can then log in to this laptop as you.');
  if (!(await ctx.confirm('  Pair the server with this laptop now?', false))) { manual(); return; }
  const key = publicKeyLine(run(serverKeyArgv(t), { timeoutMs: 30_000 }).stdout);
  if (!key) { log.warn('Could not read the public key of the server.'); manual(); return; }
  log.ok(authorizeKey(key) ? 'The server key is in ~/.ssh/authorized_keys on this laptop.' : 'The server key was in ~/.ssh/authorized_keys already.');
  const r = tty(pairArgv(t, { laptopHost: ts.dnsName, laptopUser: user }));
  if (r.code === 0) { log.ok('The server is paired with this laptop.'); return; }
  log.warn('The pairing test did not pass. Check these, then pair again:');
  console.log('    This laptop accepts SSH logins (macOS: System Settings → General → Sharing → Remote Login).');
  console.log('    The server is on Tailscale too.');
  manual();
}

export default {
  name: 'deploy',
  summary: 'From your laptop: install Mission Control on a server (VPS) over SSH',
  usage: '0to1 deploy <user@host> [--port 22] [--yes] [--from-web] [--name <your name>] [--timezone <zone>]',
  help: [
    'Run it on your laptop. It needs SSH key login to the server (test: ssh <user@host> true).',
    '--port <n>     SSH port of the server. Default: 22.',
    '--yes          Ask nothing. Never runs sudo: missing programs are listed with their install commands.',
    '--from-web     Install with the public installer (curl https://0to1.space/install.sh) and not with a copy of this app.',
    '--name, --timezone   The basics for the server. Default: the values of this laptop.',
    '',
    'Secrets are never sent. Finish on the server: ssh -t <user@host> 0to1 setup',
    'Guide: docs/DEPLOY.md',
  ].join('\n'),
  /** deps: { run, tty, pipe } replace the real ssh runners (tests). */
  async run(argv, ctx, deps = {}) {
    const run = deps.run ?? realRun;
    const tty = deps.tty ?? realTty;
    const pipe = deps.pipe ?? realPipe;
    let flags;
    let rest;
    try {
      ({ flags, rest } = parseFlags(argv, { bool: ['yes', 'y', 'from-web'], str: ['port', 'name', 'timezone'], alias: { y: 'yes' } }));
    } catch (err) {
      // Do not print the argument back: it may hold a secret someone put on the command line.
      log.err(/needs a value$/.test(err.message) ? err.message : 'Unknown option. See: 0to1 deploy --help   (secrets never go on the command line)');
      return 2;
    }
    if (rest.length !== 1) { log.err('Give one server: 0to1 deploy <user@host>'); return 2; }
    let t;
    try { t = parseTarget(rest[0], flags.port ?? 22); } catch (err) { log.err(err.message); return 2; }
    const live = ctx.isInteractive() && !flags.yes;
    const basics = { name: flags.name ?? ctx.get('owner.name') ?? '', timezone: flags.timezone ?? (ctx.get('owner.timezone') || localTimezone()) };
    const bad = validBasics(basics);
    if (bad) { log.err(bad); return 2; }

    console.log(color.bold(`Deploy 0to1 Mission Control to ${t.target}`));
    log.step(`Testing: ${probeArgv(t).join(' ')}`);
    const probe = run(probeArgv(t), { timeoutMs: 20_000 });
    if (probe.code !== 0) {
      log.err(`Cannot log in to ${t.target} without a password.`);
      const last = String(probe.stderr).trim().split('\n').at(-1);
      if (last) console.log(`    ${last}`);
      console.log(`  Give the server your SSH key, then try again: ssh-copy-id ${t.port !== 22 ? `-p ${t.port} ` : ''}${t.target}`);
      return 1;
    }
    log.ok('SSH login works.');

    const pre = await prerequisites(ctx, t, { run, tty, live });
    if (!pre) return 1;
    if (pre.os === 'linux' && pre.glibc && !glibcOk(pre.glibc) && !pre.docker) {
      log.warn(`The server has glibc ${pre.glibc}. Some tools (the Obscura browser) need glibc 2.35 or Docker. The rest works.`);
    }

    log.step(flags['from-web'] ? `Installing on the server from ${WEB_INSTALLER}` : 'Copying this app to the server and installing it');
    let inst;
    if (flags['from-web']) inst = { ...tty(webInstallArgv(t)), stage: 'install' };
    else inst = await pipe(packArgv(ctx.app), installArgv(t));
    if (inst.code !== 0) {
      log.err(inst.stage === 'pack' ? 'Could not pack this app.' : `The install on the server failed (exit ${inst.code}). Read the lines above.`);
      return 1;
    }
    log.ok('Mission Control is installed on the server.');

    log.step('Running the unattended setup on the server (no secrets)');
    const set = tty(setupArgv(t, basics));
    if (set.code !== 0) log.warn('The setup on the server is not complete yet. That is normal: it has no Claude account and no keys.');
    else log.ok('The basic setup on the server is done.');

    if (flags.yes || (live && (await ctx.confirm(`Save ${t.target} as your server on this laptop? (config deploy.host)`, true)))) {
      ctx.set('deploy.host', t.target);
      if (t.port !== 22) ctx.set('deploy.port', t.port);
      log.ok(`Saved deploy.host = ${t.target}`);
    }

    await offerPairing(ctx, t, { run, tty, live });

    console.log(`\n${color.bold('Finish on the server')}`);
    console.log('  Your Claude token and your keys are typed on the server, hidden. They never pass through this command.');
    console.log(`    ${sshHint(t, '0to1 setup')}`);
    console.log(`  If the server answers "0to1: command not found": ${sshHint(t, '.local/bin/0to1 setup')}`);
    console.log(`  Then open the dashboard from this laptop. Private network: ${sshHint(t, '0to1 connect tailscale')}`);
    console.log(`  Or an SSH tunnel: ssh -N -L 7777:127.0.0.1:7777 ${t.port !== 22 ? `-p ${t.port} ` : ''}${t.target}   then open http://127.0.0.1:7777`);
    console.log('  Guide: docs/DEPLOY.md');
    return 0;
  },
};
