// Server ↔ laptop bridge. Everything that builds a command line is a pure function (tested);
// everything that runs one takes a `run(argv, opts)` function so tests never touch the network.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ensureDir, readJson, writeJson } from '../../../cli/lib/fsutil.mjs';

export const DEFAULT_HANDOFF_DIR = '~/Desktop/0to1';
export const REMOTE_CDP_PORT = 9222;
export const LOCAL_CDP_PORT = 19222;
export const BROWSER_PROFILE = '.0to1-browser'; // under the laptop user's home
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.txt$/;

// ---------- config ----------
export function laptopConfig(cfg) {
  const l = cfg?.laptop ?? {};
  return {
    host: String(l.host ?? '').trim(),
    user: String(l.user ?? '').trim(),
    handoffDir: String(l.handoffDir || DEFAULT_HANDOFF_DIR).trim().replace(/\/+$/, ''),
    os: String(l.os ?? '').trim(), // 'darwin' | 'linux' | '' (ask the laptop)
    syncIntervalSec: Number.isFinite(Number(l.syncIntervalSec)) && Number(l.syncIntervalSec) >= 30 ? Number(l.syncIntervalSec) : 180,
  };
}

/** Problems with the laptop settings, as sentences. Empty = usable. The values go into ssh command lines, so the rules are strict. */
export function validateConfig(l) {
  const errs = [];
  if (!l.host) errs.push('laptop.host is empty. Run: 0to1 bridge pair');
  else if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(l.host)) errs.push(`laptop.host "${l.host}" is not a host name or address (letters, numbers, dots, hyphens)`);
  if (l.user && !/^[A-Za-z_][A-Za-z0-9._-]*$/.test(l.user)) errs.push(`laptop.user "${l.user}" is not a user name`);
  if (!/^(~\/|\/)[A-Za-z0-9._/-]+$/.test(l.handoffDir) || l.handoffDir.includes('..')) {
    errs.push(`laptop.handoffDir "${l.handoffDir}" must start with ~/ or / and use only letters, numbers, dots, hyphens and slashes (no spaces)`);
  }
  if (l.os && !['darwin', 'linux'].includes(l.os)) errs.push(`laptop.os "${l.os}" must be darwin or linux`);
  return errs;
}

export const isConfigured = (l) => !!l.host;
export const target = (l) => (l.user ? `${l.user}@${l.host}` : l.host);

/** A validated path as a word for the laptop's shell: ~/x → "$HOME/x", /x → '/x'. */
export function remotePath(dir) {
  if (dir.startsWith('~/')) return `"$HOME/${dir.slice(2)}"`;
  return `'${dir}'`;
}
/** The same path for rsync (relative paths start at the laptop user's home). */
export function rsyncPath(dir) {
  return dir.startsWith('~/') ? dir.slice(2) : dir;
}

// ---------- command lines (pure) ----------
export function sshOptions({ connectTimeout = 8 } = {}) {
  return ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${connectTimeout}`];
}
export function sshArgv(l, remoteCmd, opts) {
  return ['ssh', ...sshOptions(opts), target(l), remoteCmd];
}
/** The pairing check from the docs: `ssh -o BatchMode=yes <host> true`. */
export function probeArgv(l) {
  return sshArgv(l, 'true');
}
export function unameArgv(l) {
  return sshArgv(l, 'uname -s');
}

/** One round trip: make the folders, then list open and done handoff files on the laptop. */
export function listRemoteArgv(l) {
  const d = remotePath(l.handoffDir);
  return sshArgv(l, `mkdir -p ${d}/done && cd ${d} && ls -1 . && echo ---done--- && ls -1 done`);
}
export function parseRemoteList(stdout) {
  const [open = '', done = ''] = String(stdout).split('---done---');
  const names = (s) => s.split('\n').map((x) => x.trim()).filter((x) => SAFE_FILE.test(x));
  return { open: names(open), done: names(done) };
}

/** Push the open handoff files (top level, *.txt only). Never deletes anything on the laptop. */
export function rsyncPushArgv(l, localDir, files) {
  return [
    'rsync', '-az', '--timeout=20', '-e', `ssh ${sshOptions().join(' ')}`,
    ...files.map((f) => `--include=/${f}`), '--exclude=*',
    `${localDir.replace(/\/+$/, '')}/`, `${target(l)}:${rsyncPath(l.handoffDir)}/`,
  ];
}

/** Files finished on the server: move the laptop copy into its done/ folder. */
export function archiveRemoteArgv(l, files) {
  const d = remotePath(l.handoffDir);
  const list = files.filter((f) => SAFE_FILE.test(f)).map((f) => `'${f}'`).join(' ');
  return sshArgv(l, `cd ${d} && mkdir -p done && for f in ${list}; do [ -f "$f" ] && mv "$f" done/; done; true`);
}

/**
 * Decide what one sync does.
 *   localOpen: names in <home>/handoffs; remote: {open, done} on the laptop; pushed: names we pushed before
 * A file we pushed before that the laptop moved to done/ (or deleted) is done.
 */
export function planSync({ localOpen, remote, pushed }) {
  const safe = localOpen.filter((f) => SAFE_FILE.test(f));
  const skipped = localOpen.filter((f) => !SAFE_FILE.test(f));
  const was = new Set(pushed);
  const rOpen = new Set(remote.open);
  const rDone = new Set(remote.done);
  const markDone = safe.filter((f) => rDone.has(f) || (was.has(f) && !rOpen.has(f)));
  const doneSet = new Set(markDone);
  const push = safe.filter((f) => !doneSet.has(f));
  const archiveRemote = [...was].filter((f) => !safe.includes(f) && rOpen.has(f));
  return { push, markDone, archiveRemote, skipped };
}

// ---------- browser ----------
/** Shell text for the laptop: find Chrome for Testing (or a Chrome), start it headed, CDP on 127.0.0.1 only. */
export function browserStartCommand(osName, { port = REMOTE_CDP_PORT } = {}) {
  const flags = `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --user-data-dir="$HOME/${BROWSER_PROFILE}" --no-first-run --no-default-browser-check about:blank`;
  if (osName === 'darwin') {
    return [
      'BIN="$(ls -d "$HOME"/Library/Caches/ms-playwright/chromium-[0-9]*/chrome-mac*/"Google Chrome for Testing.app"/Contents/MacOS/"Google Chrome for Testing" 2>/dev/null | sort -V | tail -1)"',
      '[ -x "$BIN" ] || BIN="/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"',
      '[ -x "$BIN" ] || { echo "NO_BROWSER"; exit 3; }',
      `nohup "$BIN" ${flags} >/dev/null 2>&1 &`,
      'echo STARTED',
    ].join('; ');
  }
  return [
    'BIN="$(ls -d "$HOME"/.cache/ms-playwright/chromium-[0-9]*/chrome-linux*/chrome 2>/dev/null | sort -V | tail -1)"',
    '[ -x "$BIN" ] || BIN="$(command -v google-chrome || command -v chromium || command -v chromium-browser)"',
    '[ -x "$BIN" ] || { echo "NO_BROWSER"; exit 3; }',
    `DISPLAY="\${DISPLAY:-:0}" nohup "$BIN" ${flags} >/dev/null 2>&1 &`,
    'echo STARTED',
  ].join('; ');
}
export function browserStartArgv(l, osName, o) {
  return sshArgv(l, browserStartCommand(osName, o));
}
/** Is something listening on the CDP port on the laptop? Prints LISTEN or FREE. */
export function portCheckArgv(l, port = REMOTE_CDP_PORT) {
  return sshArgv(l, `if (lsof -iTCP:${port} -sTCP:LISTEN 2>/dev/null || ss -ltn 2>/dev/null | grep -E '[:.]${port}[[:space:]]') | grep -q .; then echo LISTEN; else echo FREE; fi`);
}
/** Quit only the browser we started. "[.]" keeps the pattern from matching the shell that runs it. */
export function browserStopArgv(l) {
  return sshArgv(l, `pkill -f '[.]${BROWSER_PROFILE.slice(1)}' ; true`);
}
export const controlSocket = (p) => path.join(p.run, 'bridge-cdp.sock');
/** ssh -L tunnel: local 127.0.0.1 → laptop 127.0.0.1. Master mode with a control socket so we can close it. */
export function tunnelOpenArgv(l, sock, { localPort = LOCAL_CDP_PORT, remotePort = REMOTE_CDP_PORT } = {}) {
  return ['ssh', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ConnectTimeout=8', '-M', '-S', sock, '-f', '-N',
    '-L', `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`, target(l)];
}
export function tunnelCheckArgv(l, sock) {
  return ['ssh', '-S', sock, '-O', 'check', target(l)];
}
export function tunnelCloseArgv(l, sock) {
  return ['ssh', '-S', sock, '-O', 'exit', target(l)];
}
export const cdpUrl = (localPort = LOCAL_CDP_PORT) => `http://127.0.0.1:${localPort}`;

// ---------- rules sync ----------
export const RULES_BLOCK_START = '<!-- 0to1:playbook:start (pushed by: 0to1 bridge rules-sync) -->';
export const RULES_BLOCK_END = '<!-- 0to1:playbook:end -->';
export const REMOTE_PLAYBOOK = '0to1-playbook';

/** Files to push: [{src, rel}] with rel under the laptop's ~/.claude. Nothing of the user's own is overwritten. */
export function rulesFiles(playbookDir) {
  const out = [];
  const main = path.join(playbookDir, 'CLAUDE.md');
  if (fs.existsSync(main)) out.push({ src: main, rel: `${REMOTE_PLAYBOOK}/CLAUDE.md` });
  let rules = [];
  try {
    rules = fs.readdirSync(path.join(playbookDir, 'rules')).filter((f) => /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/.test(f)).sort();
  } catch { /* no rules */ }
  for (const f of rules) out.push({ src: path.join(playbookDir, 'rules', f), rel: `rules/${f.startsWith('0to1-') ? f : `0to1-${f}`}` });
  return out;
}
/** Backup first: the laptop's CLAUDE.md, our earlier rule files and playbook folder. Prints the backup folder. */
export function rulesBackupArgv(l) {
  return sshArgv(l, 'C="$HOME/.claude"; B="$C/backups/0to1-rules-$(date +%Y%m%d-%H%M%S)"; mkdir -p "$B" "$C/rules" && ' +
    `{ cp -p "$C/CLAUDE.md" "$B/" 2>/dev/null; cp -p "$C"/rules/0to1-*.md "$B/" 2>/dev/null; cp -Rp "$C/${REMOTE_PLAYBOOK}" "$B/" 2>/dev/null; true; } && echo "$B"`);
}
export function rulesUnpackArgv(l) {
  return sshArgv(l, 'mkdir -p "$HOME/.claude" && tar xzf - -C "$HOME/.claude"');
}
/** Add our block to the laptop's CLAUDE.md once. The user's own text stays as it is. */
export function rulesBlockArgv(l) {
  const block = `${RULES_BLOCK_START}\\n@~/.claude/${REMOTE_PLAYBOOK}/CLAUDE.md\\n${RULES_BLOCK_END}\\n`;
  return sshArgv(l, `F="$HOME/.claude/CLAUDE.md"; touch "$F"; grep -q '0to1:playbook:start' "$F" || printf '\\n${block}' >> "$F"`);
}
export function rulesHashArgv(l, rels) {
  const files = rels.map((r) => `'${r}'`).join(' ');
  return sshArgv(l, `cd "$HOME/.claude" && (shasum -a 256 ${files} 2>/dev/null || sha256sum ${files})`);
}
export function parseHashes(stdout) {
  const out = {};
  for (const line of String(stdout).split('\n')) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim());
    if (m) out[m[2]] = m[1];
  }
  return out;
}
export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ---------- Tailscale help (printed, never run) ----------
export function tailscaleSteps(platform = process.platform) {
  const server = platform === 'darwin'
    ? ['[this machine] Install Tailscale: brew install --cask tailscale   (or https://tailscale.com/download/mac)', '[this machine] Open the Tailscale app and sign in.']
    : ['[this machine] curl -fsSL https://tailscale.com/install.sh | sh', '[this machine] sudo tailscale up'];
  return [
    ...server,
    '[laptop] Install Tailscale from https://tailscale.com/download and sign in with the same account.',
    '[laptop] Turn on SSH login. macOS: System Settings → General → Sharing → Remote Login. Linux: install and start openssh-server.',
    '[this machine] tailscale status        (shows the laptop name; use it as laptop.host)',
    '[this machine] ssh-copy-id <user>@<laptop name>        (lets this machine log in without a password)',
  ];
}

// ---------- running things ----------
/** Default runner: run(argv, {input, timeoutMs, binary}) → {code, stdout, stderr}. Never throws. */
export function realRun(argv, { input, timeoutMs = 30_000, binary = false } = {}) {
  const r = spawnSync(argv[0], argv.slice(1), { input, timeout: timeoutMs, encoding: binary ? 'buffer' : 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return { code: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? '', stderr: binary ? String(r.stderr ?? '') : r.stderr ?? (r.error?.message || '') };
}

export function isOnline(l, run = realRun) {
  return run(probeArgv(l), { timeoutMs: 12_000 }).code === 0;
}

export const syncStateFile = (p) => path.join(p.state, 'bridge-sync.json');
export const browserStateFile = (p) => path.join(p.run, 'bridge-browser.json');

export function localOpenHandoffs(p) {
  try {
    return fs.readdirSync(p.handoffs, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.txt')).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

/**
 * One sync. → {status: 'unconfigured'|'invalid'|'offline'|'ok'|'error', pushed, done, archived, detail}
 * Offline is normal (lid closed): nothing is changed and nothing is an error.
 */
export function syncOnce(p, cfg, { run = realRun, now = new Date() } = {}) {
  const l = laptopConfig(cfg);
  if (!isConfigured(l)) return { status: 'unconfigured' };
  const errs = validateConfig(l);
  if (errs.length) return { status: 'invalid', detail: errs.join('; ') };
  if (!isOnline(l, run)) return { status: 'offline' };

  const listed = run(listRemoteArgv(l), { timeoutMs: 20_000 });
  if (listed.code !== 0) return { status: 'error', detail: `cannot list ${l.handoffDir} on the laptop: ${listed.stderr.trim().split('\n').at(-1) || `exit ${listed.code}`}` };
  const state = readJson(syncStateFile(p), { pushed: [] });
  // "We pushed it and it is gone" means done only for the same laptop and folder. After a change, start clean.
  const where = { target: target(l), dir: l.handoffDir };
  const before = state.target === where.target && state.dir === where.dir ? state.pushed ?? [] : [];
  const plan = planSync({ localOpen: localOpenHandoffs(p), remote: parseRemoteList(listed.stdout), pushed: before });

  // 1. done on the laptop → done here
  const doneDir = path.join(p.handoffs, 'done');
  for (const f of plan.markDone) {
    ensureDir(doneDir);
    fs.renameSync(path.join(p.handoffs, f), path.join(doneDir, f));
  }
  // 2. done here → archived on the laptop
  let archived = [];
  if (plan.archiveRemote.length && run(archiveRemoteArgv(l, plan.archiveRemote), { timeoutMs: 20_000 }).code === 0) archived = plan.archiveRemote;
  // 3. open here → pushed
  let pushed = [];
  if (plan.push.length) {
    const r = run(rsyncPushArgv(l, p.handoffs, plan.push), { timeoutMs: 60_000 });
    if (r.code !== 0) {
      writeJson(syncStateFile(p), { ...state, ...where, pushed: before.filter((f) => !plan.markDone.includes(f) && !archived.includes(f)), lastError: now.toISOString() });
      return { status: 'error', done: plan.markDone, archived, pushed: [], detail: `rsync failed: ${r.stderr.trim().split('\n').at(-1) || `exit ${r.code}`}` };
    }
    pushed = plan.push;
  }
  writeJson(syncStateFile(p), { ...where, pushed, lastSync: now.toISOString() });
  return { status: 'ok', pushed, done: plan.markDone, archived, skipped: plan.skipped };
}

/** Sleep time for the sync loop: the normal interval when online, a growing pause (max 15 min) when not. */
export function nextDelayMs({ status, baseSec = 180, prevMs = 0 }) {
  const base = baseSec * 1000;
  if (status === 'ok') return base;
  if (status === 'unconfigured' || status === 'invalid') return 600_000;
  return Math.min(900_000, Math.max(base, prevMs) * 2);
}

/** Pack the rules for the laptop as a tar.gz buffer (staged in a temp folder so the paths are exact). */
export function packRules(files, run = realRun) {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-rules-'));
  try {
    for (const f of files) {
      ensureDir(path.dirname(path.join(stage, f.rel)));
      fs.copyFileSync(f.src, path.join(stage, f.rel));
    }
    const r = run(['tar', 'czf', '-', '-C', stage, ...files.map((f) => f.rel)], { binary: true });
    if (r.code !== 0) throw new Error(`tar failed: ${r.stderr}`);
    return r.stdout;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
