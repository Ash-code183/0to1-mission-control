// Bridge checks → [{name, ok, warn, detail, fix}]. An offline laptop is a warning, not a failure.
import fs from 'node:fs';
import { readJson } from '../../cli/lib/fsutil.mjs';
import * as B from './lib/bridge.mjs';
import * as T from './lib/tailscale.mjs';
import { kindOf } from '../../cli/commands/lib/home.mjs';

/** Remote access (a server only): the dashboard address, Tailscale, and what `tailscale serve` shares. */
export function remoteDoctor(ctx, deps = {}) {
  if ((deps.kind ?? kindOf(ctx)) !== 'server') return [];
  return T.remoteChecks(ctx, T.detect(deps.run ?? B.realRun, { port: ctx.config.server.port }));
}

export async function doctor(ctx, deps = {}) {
  const run = deps.run ?? B.realRun;
  const out = [...remoteDoctor(ctx, deps)];
  for (const bin of ['ssh', 'rsync']) {
    const where = ctx.which(bin);
    out.push({ name: `bridge: ${bin}`, ok: !!where, detail: where || 'not found', fix: bin === 'ssh' ? 'Install the OpenSSH client' : 'brew install rsync / apt install rsync' });
  }
  const l = B.laptopConfig(ctx.config);
  if (!B.isConfigured(l)) {
    out.push({ name: 'bridge: laptop', ok: true, warn: true, detail: 'no laptop is paired', fix: '0to1 bridge pair' });
    return out;
  }
  const errs = B.validateConfig(l);
  out.push({ name: 'bridge: settings', ok: !errs.length, detail: errs.length ? errs.join('; ') : `${B.target(l)} → ${l.handoffDir}`, fix: '0to1 bridge pair' });
  if (errs.length) return out;

  const online = B.isOnline(l, run);
  out.push({ name: 'bridge: connection', ok: true, warn: !online, detail: online ? 'online' : 'offline (asleep, lid closed, or no SSH key)', fix: online ? undefined : `Wake the laptop. If it is on: ssh-copy-id ${B.target(l)}` });

  const sock = B.controlSocket(ctx.paths);
  const st = readJson(B.browserStateFile(ctx.paths), null);
  const tunnel = fs.existsSync(sock) && online && run(B.tunnelCheckArgv(l, sock), { timeoutMs: 8000 }).code === 0;
  const hours = st?.openedAt ? (Date.now() - Date.parse(st.openedAt)) / 3_600_000 : 0;
  out.push({
    name: 'bridge: browser tunnel',
    ok: true,
    warn: tunnel || !!st?.started,
    detail: tunnel ? `open for ${hours.toFixed(1)} h at ${B.cdpUrl(st?.localPort)}` : st?.started ? 'the tunnel is closed but the laptop browser may still run' : 'closed',
    fix: tunnel || st?.started ? '0to1 bridge browser close' : undefined,
  });
  const s = readJson(B.syncStateFile(ctx.paths), {});
  out.push({ name: 'bridge: last sync', ok: true, detail: s.lastSync || 'never', fix: s.lastSync ? undefined : '0to1 bridge sync' });
  return out;
}
