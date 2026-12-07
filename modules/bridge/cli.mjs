// `0to1 bridge …` — connect this machine to your laptop: handoff files, a visible browser, rules.
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, readJson, writeAtomic, writeJson } from '../../cli/lib/fsutil.mjs';
import * as B from './lib/bridge.mjs';
import * as T from './lib/tailscale.mjs';

const USAGE = `0to1 bridge pair [--handoff]        set the laptop and test the connection
0to1 bridge status                  show the connection, the tunnel and the last sync
0to1 bridge sync [--quiet]          push open handoffs to the laptop, pull the ones marked done
0to1 bridge browser open|close      a visible Chrome on the laptop that agents here can drive
0to1 bridge rules-sync [--yes]      copy the playbook rules to the laptop's ~/.claude (with a backup)`;

function localDate(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** Text of the handoff that explains pairing. Commands on their own lines, no secrets. */
export function pairHandoffText(l, platform = process.platform) {
  const steps = B.tailscaleSteps(platform);
  return [
    'WHAT: Connect this machine to your laptop (SSH over Tailscale)',
    'WHY: Agents need the laptop for handoff files and for a browser you can watch',
    'FROM: 0to1 bridge pair',
    '',
    ...steps.map((s, i) => `${i + 1}. ${s.replace(/^(\[[^\]]+\]) /, '$1\n')}`),
    `${steps.length + 1}. [this machine]\n0to1 bridge pair`,
    '',
    `Laptop: ${l.host ? B.target(l) : '(not set yet)'}`,
    '',
  ].join('\n');
}

/** Devices on the tailnet, names only. Empty when Tailscale is not installed or not connected. */
export function pairPeers(run) {
  if (run(T.versionArgv(), { timeoutMs: 8000 }).code !== 0) return [];
  const r = run(T.statusArgv(), { timeoutMs: 8000 });
  const st = T.parseStatus(r.code === 0 ? r.stdout : '');
  return st.running ? st.peers.filter((p) => p.dnsName) : [];
}
/** "2" → the tailnet name of the second device in the list; anything else → null. */
export function pickPeer(peers, answer) {
  const a = String(answer ?? '').trim();
  return /^\d+$/.test(a) && peers[Number(a) - 1] ? peers[Number(a) - 1].dnsName : null;
}

async function pair(ctx, flags, run) {
  const cur = B.laptopConfig(ctx.config);
  ctx.log.info('Pair this machine with your laptop. It needs SSH login to the laptop without a password (a key).');
  const one = (label, key, def, check) => ctx.ask(label, { default: def, env: key, validate: check });
  const hostCheck = (v) => B.validateConfig({ ...cur, host: v, user: '' }).find((e) => e.includes('laptop.host')) || '';
  // With Tailscale up, offer the devices of the private network by name. A number picks one.
  const peers = ctx.isInteractive() ? pairPeers(run) : [];
  if (peers.length) {
    ctx.log.info('Devices on your Tailscale network:');
    peers.forEach((p, i) => ctx.log.info(`  ${i + 1}. ${p.name}${p.os ? ` (${p.os})` : ''}${p.online ? '' : ' · offline'}`));
  }
  const typed = await one(peers.length ? 'Laptop: a number from the list, or a host name' : 'Laptop host name or address', 'MC_LAPTOP_HOST', cur.host,
    (v) => (pickPeer(peers, v) ? '' : hostCheck(v)));
  const host = pickPeer(peers, typed) ?? typed;
  const user = await one('User name on the laptop (empty = same as here)', 'MC_LAPTOP_USER', cur.user, (v) => B.validateConfig({ ...cur, host: 'x', user: v }).find((e) => e.includes('laptop.user')) || '');
  const handoffDir = await one('Folder on the laptop for handoff files', 'MC_LAPTOP_HANDOFF_DIR', cur.handoffDir, (v) => B.validateConfig({ ...cur, host: 'x', user: '', handoffDir: v }).find((e) => e.includes('handoffDir')) || '');
  const l = { ...cur, host, user, handoffDir };

  const writeHandoff = () => {
    const file = path.join(ensureDir(ctx.paths.handoffs), `${localDate()}-bridge-pair.txt`);
    writeAtomic(file, pairHandoffText(l, ctx.platform));
    ctx.log.ok(`Wrote the steps to ${file}`);
  };
  const printSteps = () => {
    ctx.log.info('To connect the two machines with Tailscale (a private network), run these yourself:');
    for (const s of B.tailscaleSteps(ctx.platform)) ctx.log.info(`  ${s}`);
  };

  if (!host) {
    printSteps();
    if (flags.handoff) writeHandoff();
    ctx.log.warn('No laptop set. Run this command again when you know the laptop name.');
    return 1;
  }
  ctx.set('laptop.host', host);
  ctx.set('laptop.user', user);
  ctx.set('laptop.handoffDir', handoffDir);

  ctx.log.step(`Testing: ${B.probeArgv(l).join(' ')}`);
  if (!B.isOnline(l, run)) {
    ctx.log.warn(`Cannot log in to ${B.target(l)}. The laptop is asleep or offline, or this machine has no key for it.`);
    ctx.log.info(`  If the laptop is on: ssh-copy-id ${B.target(l)}`);
    printSteps();
    if (flags.handoff) writeHandoff();
    ctx.log.dim('  The settings are saved. Run "0to1 bridge pair" again to test.');
    return 1;
  }
  const uname = run(B.unameArgv(l), { timeoutMs: 12_000 });
  const osName = /darwin/i.test(uname.stdout) ? 'darwin' : /linux/i.test(uname.stdout) ? 'linux' : '';
  if (osName) ctx.set('laptop.os', osName);
  const made = run(B.listRemoteArgv(l), { timeoutMs: 20_000 });
  ctx.log.ok(`Connected to ${B.target(l)}${osName ? ` (${osName === 'darwin' ? 'macOS' : 'Linux'})` : ''}.`);
  if (made.code === 0) ctx.log.ok(`Handoff folder on the laptop: ${handoffDir}`);
  else ctx.log.warn(`Could not make ${handoffDir} on the laptop: ${made.stderr.trim().split('\n').at(-1) || `exit ${made.code}`}`);
  ctx.log.dim('  Next: 0to1 bridge sync   ·   0to1 bridge browser open');
  return 0;
}

function tunnelUp(ctx, l, run) {
  const sock = B.controlSocket(ctx.paths);
  return fs.existsSync(sock) && run(B.tunnelCheckArgv(l, sock), { timeoutMs: 8000 }).code === 0;
}

function status(ctx, run) {
  const l = B.laptopConfig(ctx.config);
  if (!B.isConfigured(l)) { ctx.log.info('No laptop is paired. Run: 0to1 bridge pair'); return 0; }
  const errs = B.validateConfig(l);
  if (errs.length) { for (const e of errs) ctx.log.err(e); return 1; }
  const online = B.isOnline(l, run);
  ctx.log.info(`Laptop:         ${B.target(l)}${l.os ? ` (${l.os === 'darwin' ? 'macOS' : 'Linux'})` : ''}`);
  ctx.log.info(`Connection:     ${online ? 'online' : 'offline (asleep, lid closed or no network)'}`);
  ctx.log.info(`Handoff folder: ${l.handoffDir}`);
  ctx.log.info(`Open handoffs:  ${B.localOpenHandoffs(ctx.paths).length}`);
  const s = readJson(B.syncStateFile(ctx.paths), {});
  ctx.log.info(`Last sync:      ${s.lastSync || 'never'}`);
  const up = online && tunnelUp(ctx, l, run);
  const bs = readJson(B.browserStateFile(ctx.paths), null);
  ctx.log.info(`Browser tunnel: ${up ? `open at ${B.cdpUrl(bs?.localPort)}. Close it when you are done: 0to1 bridge browser close` : 'closed'}`);
  return 0;
}

function sync(ctx, flags, run) {
  const r = B.syncOnce(ctx.paths, ctx.config, { run });
  const say = flags.quiet ? () => {} : (m) => ctx.log.info(m);
  if (r.status === 'unconfigured') say('No laptop is paired. Run: 0to1 bridge pair');
  else if (r.status === 'offline') say('The laptop is offline. Nothing to do. The next sync will catch up.');
  else if (r.status === 'invalid' || r.status === 'error') { ctx.log.err(r.detail); return 1; }
  else {
    say(`Synced. Pushed ${r.pushed.length} open handoff(s), marked ${r.done.length} done, archived ${r.archived.length} on the laptop.`);
    for (const f of r.skipped ?? []) ctx.log.warn(`not synced (file name has unusual characters): ${f}`);
  }
  return 0;
}

function ready(ctx, run) {
  const l = B.laptopConfig(ctx.config);
  if (!B.isConfigured(l)) { ctx.log.err('No laptop is paired. Run: 0to1 bridge pair'); return null; }
  const errs = B.validateConfig(l);
  if (errs.length) { for (const e of errs) ctx.log.err(e); return null; }
  if (!B.isOnline(l, run)) { ctx.log.err(`The laptop (${B.target(l)}) is offline. Wake it and try again.`); return null; }
  return l;
}

function browserOpen(ctx, run, sleep) {
  const l = ready(ctx, run);
  if (!l) return 1;
  const sock = B.controlSocket(ctx.paths);
  const stateFile = B.browserStateFile(ctx.paths);
  if (tunnelUp(ctx, l, run)) {
    ctx.log.ok(`The browser tunnel is already open: ${B.cdpUrl(readJson(stateFile, {})?.localPort)}`);
    return 0;
  }
  let osName = l.os;
  if (!osName) osName = /darwin/i.test(run(B.unameArgv(l), { timeoutMs: 12_000 }).stdout) ? 'darwin' : 'linux';
  const listening = () => /LISTEN/.test(run(B.portCheckArgv(l), { timeoutMs: 12_000 }).stdout);
  const prev = readJson(stateFile, null);
  let started = false;
  if (listening()) {
    if (!prev?.started) {
      ctx.log.err(`Something on the laptop already uses port ${B.REMOTE_CDP_PORT}, and this tool did not start it. Close that browser first. Nothing was changed.`);
      return 1;
    }
    started = true; // our own browser from an earlier open: use it again
  } else {
    const r = run(B.browserStartArgv(l, osName), { timeoutMs: 20_000 });
    if (/NO_BROWSER/.test(r.stdout) || r.code !== 0) {
      ctx.log.err('No Chrome for Testing on the laptop. Install it there (run this on the laptop yourself): npx playwright install chromium');
      return 1;
    }
    started = true;
    for (let i = 0; i < 10 && !listening(); i++) sleep(500);
  }
  ensureDir(ctx.paths.run);
  try { fs.rmSync(sock, { force: true }); } catch { /* stale socket */ }
  const t = run(B.tunnelOpenArgv(l, sock), { timeoutMs: 20_000 });
  if (t.code !== 0) {
    ctx.log.err(`Could not open the tunnel: ${t.stderr.trim().split('\n').at(-1) || `exit ${t.code}`}`);
    if (started && !prev?.started) run(B.browserStopArgv(l), { timeoutMs: 12_000 });
    return 1;
  }
  writeJson(stateFile, { started, localPort: B.LOCAL_CDP_PORT, remotePort: B.REMOTE_CDP_PORT, openedAt: new Date().toISOString() });
  ctx.log.ok(`Browser is open on the laptop. Connect with CDP: ${B.cdpUrl()}`);
  ctx.log.dim('  The port answers on this machine only (127.0.0.1). Close it when you are done: 0to1 bridge browser close');
  return 0;
}

function browserClose(ctx, run) {
  const l = B.laptopConfig(ctx.config);
  if (!B.isConfigured(l) || B.validateConfig(l).length) { ctx.log.err('No laptop is paired. Run: 0to1 bridge pair'); return 1; }
  const sock = B.controlSocket(ctx.paths);
  const stateFile = B.browserStateFile(ctx.paths);
  const st = readJson(stateFile, null);
  let closedTunnel = false;
  if (fs.existsSync(sock)) {
    closedTunnel = run(B.tunnelCloseArgv(l, sock), { timeoutMs: 8000 }).code === 0;
    try { fs.rmSync(sock, { force: true }); } catch { /* gone */ }
  }
  let closedBrowser = false;
  if (st?.started) {
    if (B.isOnline(l, run)) closedBrowser = run(B.browserStopArgv(l), { timeoutMs: 12_000 }).code === 0;
    else ctx.log.warn('The laptop is offline, so its browser was not closed. Run this again when it is online.');
  }
  if (closedBrowser || !st?.started) fs.rmSync(stateFile, { force: true });
  ctx.log.ok(`Tunnel ${closedTunnel ? 'closed' : 'was not open'}. Browser ${closedBrowser ? 'closed' : st?.started ? 'still open' : 'was not started by this tool'}.`);
  return st?.started && !closedBrowser ? 1 : 0;
}

async function rulesSync(ctx, flags, run) {
  const from = flags.from || path.join(ctx.paths.root, 'playbook');
  const files = B.rulesFiles(from);
  if (!files.length) { ctx.log.err(`No playbook in ${from}. Run: 0to1 playbook render`); return 1; }
  const l = ready(ctx, run);
  if (!l) return 1;
  ctx.log.info(`This copies ${files.length} file(s) to ${B.target(l)}:~/.claude (${B.REMOTE_PLAYBOOK}/ and rules/0to1-*.md).`);
  ctx.log.info('It makes a backup on the laptop first. Your own CLAUDE.md text stays; one marked block is added once.');
  if (!flags.yes && !(await ctx.confirm('Continue?', true))) return 0;

  const b = run(B.rulesBackupArgv(l), { timeoutMs: 20_000 });
  if (b.code !== 0) { ctx.log.err(`Backup on the laptop failed, so nothing was copied: ${b.stderr.trim().split('\n').at(-1) || `exit ${b.code}`}`); return 1; }
  ctx.log.ok(`Backup on the laptop: ${b.stdout.trim().split('\n').at(-1)}`);
  const u = run(B.rulesUnpackArgv(l), { input: B.packRules(files, run), timeoutMs: 60_000 });
  if (u.code !== 0) { ctx.log.err(`Copy failed: ${u.stderr.trim().split('\n').at(-1) || `exit ${u.code}`}`); return 1; }
  run(B.rulesBlockArgv(l), { timeoutMs: 20_000 });
  const remote = B.parseHashes(run(B.rulesHashArgv(l, files.map((f) => f.rel)), { timeoutMs: 20_000 }).stdout);
  let bad = 0;
  for (const f of files) {
    const same = remote[f.rel] === B.sha256(fs.readFileSync(f.src));
    if (!same) { bad++; ctx.log.err(`differs on the laptop: ${f.rel}`); }
  }
  if (bad) return 1;
  ctx.log.ok(`${files.length} file(s) copied and checked.`);
  return 0;
}

function parseFlags(argv) {
  const flags = {};
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--from') flags.from = argv[++i];
    else if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = true;
    else words.push(argv[i]);
  }
  return { flags, words };
}

export default {
  name: 'bridge',
  summary: 'Connect this machine to your laptop: handoff files, a visible browser, rules',
  usage: USAGE,
  /** deps.run(argv, opts) and deps.sleep(ms) are injected in tests. */
  async run(argv, ctx, deps = {}) {
    const run = deps.run ?? B.realRun;
    const sleep = deps.sleep ?? ((ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
    const { flags, words } = parseFlags(argv);
    const [sub, action] = words;
    if (sub === 'pair') return pair(ctx, flags, run);
    if (sub === 'status') return status(ctx, run);
    if (sub === 'sync') return sync(ctx, flags, run);
    if (sub === 'browser' && action === 'open') return browserOpen(ctx, run, sleep);
    if (sub === 'browser' && action === 'close') return browserClose(ctx, run);
    if (sub === 'rules-sync') return rulesSync(ctx, flags, run);
    console.log(USAGE);
    return sub && sub !== 'help' ? 2 : 0;
  },
};
