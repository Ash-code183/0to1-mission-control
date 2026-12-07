// Service unit text (systemd and launchd). Pure functions: text in, text out. No system calls here.
import os from 'node:os';
import path from 'node:path';
import { ENGINE_BIN } from '../../lib/paths.mjs';
import { engineEnv } from '../../lib/engine.mjs';
import { envFor, scopeFile } from '../../lib/secrets.mjs';
import { engineStartArgs } from './enginefile.mjs';
import { logFile, ENGINE_ID } from './proc.mjs';

export const UNIT_PREFIX = '0to1';
export const LAUNCHD_PREFIX = 'space.0to1';
export const unitName = (id) => `${UNIT_PREFIX}-${id}.service`;
export const launchdLabel = (id) => `${LAUNCHD_PREFIX}.${id}`;

function sdArg(a) {
  const s = String(a).replace(/%/g, '%%').replace(/\$/g, '$$$$'); // % and $ are special in Exec lines
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `"${s.replace(/(["\\])/g, '\\$1')}"`;
}
const sdCmd = (argv) => argv.map(sdArg).join(' ');
const sdEnv = (k, v) => `Environment="${k}=${String(v).replace(/%/g, '%%').replace(/(["\\])/g, '\\$1')}"`;

/**
 * systemd unit text.
 * spec: { description, exec:[...], pre?:[[...]], post?:[[...]], cwd, env:{}, envFiles:[], logFile, user?, system? }
 * system=true → a system unit (User=, multi-user.target); else a `systemctl --user` unit.
 */
export function systemdUnit(spec) {
  const L = [];
  L.push('[Unit]', `Description=${spec.description}`, 'After=network-online.target', 'Wants=network-online.target');
  for (const a of spec.after ?? []) L.push(`After=${a}`);
  L.push('', '[Service]', 'Type=simple');
  if (spec.system && spec.user) L.push(`User=${spec.user}`);
  if (spec.cwd) L.push(`WorkingDirectory=${spec.cwd}`);
  for (const [k, v] of Object.entries(spec.env ?? {}).sort(([a], [b]) => a.localeCompare(b))) L.push(sdEnv(k, v));
  for (const f of spec.envFiles ?? []) L.push(`EnvironmentFile=-${f}`);
  for (const c of spec.pre ?? []) L.push(`ExecStartPre=${sdCmd(c)}`);
  L.push(`ExecStart=${sdCmd(spec.exec)}`);
  for (const c of spec.post ?? []) L.push(`ExecStartPost=-${sdCmd(c)}`);
  if (spec.logFile) L.push(`StandardOutput=append:${spec.logFile}`, `StandardError=append:${spec.logFile}`);
  // KillMode=process: a restart stops only this process. Agent terminals keep running.
  L.push('Restart=always', 'RestartSec=5', 'KillMode=process');
  L.push('', '[Install]', `WantedBy=${spec.system ? 'multi-user.target' : 'default.target'}`, '');
  return L.join('\n');
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** launchd plist text. spec: { label, exec:[...], cwd, env:{}, logFile } */
export function launchdPlist(spec) {
  const L = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key><string>${xml(spec.label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...spec.exec.map((a) => `    <string>${xml(a)}</string>`),
    '  </array>',
  ];
  if (spec.cwd) L.push(`  <key>WorkingDirectory</key><string>${xml(spec.cwd)}</string>`);
  const env = Object.entries(spec.env ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (env.length) {
    L.push('  <key>EnvironmentVariables</key>', '  <dict>');
    for (const [k, v] of env) L.push(`    <key>${xml(k)}</key><string>${xml(v)}</string>`);
    L.push('  </dict>');
  }
  L.push('  <key>RunAtLoad</key><true/>', '  <key>KeepAlive</key><true/>');
  if (spec.logFile) L.push(`  <key>StandardOutPath</key><string>${xml(spec.logFile)}</string>`, `  <key>StandardErrorPath</key><string>${xml(spec.logFile)}</string>`);
  L.push('</dict>', '</plist>', '');
  return L.join('\n');
}

/**
 * Unit specs for one install: the engine first, then one per module service.
 * inputs: { p, cfg, app, cli, node, services (from serviceDefs), user, basePath, home }
 * Secret values never enter a unit: systemd reads them from the secret files (EnvironmentFile),
 * launchd units start through the CLI, which loads them at run time.
 */
export function unitSpecs({ p, cfg, app, cli, node = process.execPath, services = [], user = os.userInfo().username, basePath = process.env.PATH, home = os.homedir() }) {
  const base = { PATH: basePath || '/usr/local/bin:/usr/bin:/bin', HOME: home };
  const env = engineEnv(p, cfg, base);
  for (const k of Object.keys(envFor(['core'], p))) delete env[k]; // secrets stay in their file
  const shared = { MC_HOME: p.root, MC_APP: app, PATH: env.PATH, HOME: home };
  const specs = [{
    id: ENGINE_ID,
    description: '0to1 Mission Control',
    exec: [path.join(p.bin, ENGINE_BIN), ...engineStartArgs(cfg)],
    pre: [[node, cli, 'start', '--prepare']],
    post: [[node, cli, 'start', '--link-roles']],
    cwd: home,
    env,
    envFiles: [scopeFile('core', p)],
    logFile: logFile(p, ENGINE_ID),
    user,
    launchdExec: [node, cli, 'start', '--foreground', '--only', ENGINE_ID],
    launchdEnv: shared,
  }];
  for (const s of services) {
    specs.push({
      id: s.id,
      description: `0to1 Mission Control: ${s.module} ${s.name}`,
      exec: [s.cmd, ...s.args],
      cwd: s.cwd,
      env: shared,
      envFiles: s.envScopes.map((scope) => scopeFile(scope, p)),
      logFile: logFile(p, s.id),
      after: [unitName(ENGINE_ID)],
      user,
      launchdExec: [node, cli, 'start', '--foreground', '--only', s.id],
      launchdEnv: shared,
    });
  }
  return specs;
}

/** → [{file, text}] for systemd. */
export function renderSystemd(specs, { system = false } = {}) {
  return specs.map((s) => ({ id: s.id, file: unitName(s.id), text: systemdUnit({ ...s, system }) }));
}

/** → [{file, text}] for launchd. */
export function renderLaunchd(specs) {
  return specs.map((s) => ({ id: s.id, file: `${launchdLabel(s.id)}.plist`, label: launchdLabel(s.id), text: launchdPlist({ label: launchdLabel(s.id), exec: s.launchdExec, cwd: s.cwd, env: s.launchdEnv, logFile: s.logFile }) }));
}
