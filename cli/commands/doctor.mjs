import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { enabledModules, importModuleFile } from '../lib/manifest.mjs';
import { SCOPES } from '../lib/secrets.mjs';
import { log, color } from '../lib/log.mjs';
import { parseFlags, table } from './lib/args.mjs';
import { checkPrereqs, installHint, packageManager } from './lib/prereqs.mjs';
import { ENGINE_ID, running } from './lib/proc.mjs';
import { installedMode } from './lib/svc.mjs';

const mode = (f) => (fs.statSync(f).mode & 0o777);
const oct = (m) => m.toString(8).padStart(3, '0');

function permChecks(ctx) {
  const p = ctx.paths;
  const out = [];
  const want = [[p.secretsDir, 0o700], [path.join(p.run, 'tmux'), 0o700], ...SCOPES.map((s) => [ctx.secrets.file(s), 0o600])];
  const bad = [];
  let missing = 0;
  for (const [f, m] of want) {
    if (!fs.existsSync(f)) { missing++; continue; }
    if (mode(f) !== m) bad.push(`${f} is ${oct(mode(f))}, must be ${oct(m)}`);
  }
  out.push({
    name: 'home folder',
    ok: fs.existsSync(p.root) && missing === 0,
    detail: fs.existsSync(p.root) ? (missing ? `${missing} folder(s) or file(s) missing in ${p.root}` : p.root) : `${p.root} does not exist`,
    fix: '0to1 setup',
  });
  out.push({
    name: 'private file modes',
    ok: bad.length === 0,
    detail: bad.length ? bad.join('; ') : 'secrets 700/600, run/tmux 700',
    fix: bad.length ? `chmod 700 ${p.secretsDir} ${path.join(p.run, 'tmux')} && chmod 600 ${p.secretsDir}/*.env` : undefined,
  });
  return out;
}

function configChecks(ctx) {
  const out = [];
  const cfg = ctx.config;
  const problems = [];
  const port = cfg.server?.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push(`server.port "${port}" is not a port number`);
  if (typeof cfg.server?.bind !== 'string' || !cfg.server.bind) problems.push('server.bind is empty');
  if (!Array.isArray(cfg.modules?.enabled)) problems.push('modules.enabled is not a list');
  out.push({ name: 'config', ok: problems.length === 0, detail: problems.length ? problems.join('; ') : ctx.paths.config, fix: problems.length ? '0to1 setup --reconfigure' : undefined });
  const open = cfg.server?.bind === '0.0.0.0';
  out.push({
    name: 'network bind',
    ok: true,
    warn: open,
    detail: open ? 'bind 0.0.0.0: every network can reach the dashboard, and it has no login' : `${cfg.server?.bind} (${cfg.server?.bind === '127.0.0.1' ? 'this machine only' : 'one address'})`,
    fix: open ? '0to1 config set server.bind 127.0.0.1 && 0to1 restart' : undefined,
  });
  return out;
}

function engineBinaryCheck(ctx) {
  const bin = ctx.engine.binary();
  if (!bin) return { name: 'engine binary', ok: false, detail: 'not installed', fix: '0to1 setup   (or: 0to1 setup --engine-bin <file>)' };
  let exec = true;
  try { fs.accessSync(bin, fs.constants.X_OK); } catch { exec = false; }
  return { name: 'engine binary', ok: exec, detail: exec ? bin : `${bin} is not executable`, fix: exec ? undefined : `chmod 755 ${bin}` };
}

async function engineReachCheck(ctx) {
  const managed = installedMode(ctx);
  const info = running(ctx.paths, ENGINE_ID);
  if (!info && !managed) return { name: 'engine reachable', ok: true, detail: 'not running (start it: 0to1 start)' };
  try {
    const r = await ctx.engine.get('/api/health', { timeoutMs: 4000 });
    const ok = r.status >= 200 && r.status < 500;
    return { name: 'engine reachable', ok, detail: `${ctx.engine.url()} answered HTTP ${r.status}`, fix: ok ? undefined : '0to1 restart' };
  } catch {
    return { name: 'engine reachable', ok: false, detail: `${ctx.engine.url()} does not answer`, fix: '0to1 restart   then: 0to1 logs' };
  }
}

function diskCheck(ctx) {
  try {
    const dir = fs.existsSync(ctx.paths.root) ? ctx.paths.root : path.dirname(ctx.paths.root);
    const s = fs.statfsSync(dir);
    const usedPct = Math.round((1 - Number(s.bavail) / Number(s.blocks)) * 100);
    const freeGb = (Number(s.bavail) * Number(s.bsize)) / 1e9;
    const alert = Number(ctx.config.ops?.diskAlertPct) || 85;
    return {
      name: 'disk space',
      ok: usedPct < 97,
      warn: usedPct >= alert && usedPct < 97,
      detail: `${100 - usedPct}% free (${freeGb.toFixed(1)} GB)`,
      fix: usedPct >= alert ? 'Free some disk space. Old backups are in: 0to1 backup --help' : undefined,
    };
  } catch (err) {
    return { name: 'disk space', ok: true, warn: true, detail: `cannot read disk usage: ${err.message}` };
  }
}

function moduleRequirementChecks(ctx, mods) {
  const out = [];
  const pm = packageManager(ctx.platform);
  const ids = new Set(mods.map((m) => m.id));
  for (const m of mods) {
    for (const b of m.requires?.bins ?? []) {
      const at = ctx.which(b.name);
      out.push({ module: m.id, name: `${m.id}: needs ${b.name}`, ok: !!at || !!b.optional, warn: !at && !!b.optional, detail: at || (b.optional ? 'not found (optional)' : 'not found'), fix: at ? undefined : b.help || installHint(b.name, pm) });
    }
    for (const dep of m.requires?.modules ?? []) {
      if (!ids.has(dep)) out.push({ module: m.id, name: `${m.id}: needs module ${dep}`, ok: false, detail: `module ${dep} is off`, fix: '0to1 setup --reconfigure' });
    }
    for (const s of m.requires?.secrets ?? []) {
      const has = ctx.secrets.has(s.name);
      if (s.required) out.push({ module: m.id, name: `${m.id}: secret ${s.name}`, ok: has, detail: has ? 'set' : 'missing', fix: has ? undefined : `0to1 secret set ${s.name}${s.url ? `   (get it: ${s.url})` : ''}` });
    }
  }
  return out;
}

async function moduleDoctorChecks(ctx, mods) {
  const out = [];
  for (const m of mods) {
    if (!m.doctor) continue;
    try {
      const mod = await importModuleFile(m, m.doctor);
      const fn = mod.doctor ?? mod.default;
      const res = (await fn(ctx)) ?? [];
      for (const c of res) out.push({ module: m.id, name: `${m.id}: ${c.name}`, ok: !!c.ok, warn: !!c.warn, detail: c.detail ?? '', fix: c.fix });
    } catch (err) {
      out.push({ module: m.id, name: `${m.id}: doctor`, ok: false, detail: `check failed to run: ${err.message}`, fix: '0to1 update' });
    }
  }
  return out;
}

/** → { ok, failed, warnings, checks:[{name, ok, warn, detail, fix, module?}] } */
export async function runDoctor(ctx) {
  let mods = [];
  const checks = [];
  try { mods = enabledModules(ctx.config, ctx.app); } catch (err) { checks.push({ name: 'modules', ok: false, detail: err.message }); }
  checks.push(...checkPrereqs(ctx), ...permChecks(ctx), engineBinaryCheck(ctx), ...configChecks(ctx));
  checks.push(...moduleRequirementChecks(ctx, mods), await engineReachCheck(ctx), diskCheck(ctx), ...(await moduleDoctorChecks(ctx, mods)));
  // Remote access (servers): always checked, also when the bridge module is off (it owns the code).
  if (!mods.some((m) => m.id === 'bridge')) {
    try {
      const { remoteDoctor } = await import(pathToFileURL(path.join(ctx.app, 'modules', 'bridge', 'doctor.mjs')).href);
      checks.push(...remoteDoctor(ctx).map((c) => ({ ...c, module: 'remote' })));
    } catch { /* no bridge module in this install */ }
  }
  const norm = checks.map((c) => ({ name: c.name, ok: !!c.ok, warn: !!c.warn, detail: c.detail ?? '', ...(c.fix ? { fix: c.fix } : {}), ...(c.module ? { module: c.module } : {}) }));
  const failed = norm.filter((c) => !c.ok).length;
  return { ok: failed === 0, failed, warnings: norm.filter((c) => c.ok && c.warn).length, checks: norm };
}

export function printDoctor(report) {
  const mark = (c) => (!c.ok ? color.red('FAIL') : c.warn ? color.yellow('WARN') : color.green('ok'));
  console.log(table([['', 'CHECK', 'DETAIL'], ...report.checks.map((c) => [mark(c), c.name, c.detail])]));
  const todo = report.checks.filter((c) => (!c.ok || c.warn) && c.fix);
  if (todo.length) {
    console.log('\nHow to fix:');
    for (const c of todo) console.log(`  ${c.name}: ${c.fix}`);
  }
  console.log('');
  if (report.ok) log.ok(`All checks passed${report.warnings ? ` (${report.warnings} warning${report.warnings > 1 ? 's' : ''})` : ''}.`);
  else log.err(`${report.failed} check${report.failed > 1 ? 's' : ''} failed.`);
}

export default {
  name: 'doctor',
  summary: 'Check that everything is in place',
  usage: '0to1 doctor [--json]',
  help: 'Exit code 1 when a check fails. Warnings do not fail.',
  async run(argv, ctx) {
    const { flags } = parseFlags(argv, { bool: ['json'] });
    const report = await runDoctor(ctx);
    if (flags.json) console.log(JSON.stringify(report, null, 2));
    else printDoctor(report);
    return report.ok ? 0 : 1;
  },
};
