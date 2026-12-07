import { enabledModules } from '../lib/manifest.mjs';
import { color } from '../lib/log.mjs';
import { parseFlags, table } from './lib/args.mjs';
import { ENGINE_ID, running, serviceDefs, uptime } from './lib/proc.mjs';
import { installedMode, serviceStatus } from './lib/svc.mjs';

/** → { running, url, managedBy, engine:{...}, services:[...] } */
export async function collectStatus(ctx) {
  const mode = installedMode(ctx);
  const managed = new Map(serviceStatus(ctx, mode).map((u) => [u.id, u]));
  const one = (id) => {
    const m = managed.get(id);
    if (m) return { id, running: m.active, pid: m.pid, started: m.started, uptime: m.active ? uptime(m) : '' };
    const info = running(ctx.paths, id);
    return { id, running: !!info, pid: info?.pid ?? null, started: info?.started, uptime: info ? uptime(info) : '' };
  };
  const engine = one(ENGINE_ID);
  engine.url = ctx.engine.url();
  engine.reachable = false;
  if (engine.running) {
    try { engine.reachable = (await ctx.engine.get('/api/health', { timeoutMs: 3000 })).status > 0; } catch { /* down */ }
  }
  const services = serviceDefs(enabledModules(ctx.config, ctx.app), ctx.which).map((d) => ({ ...one(d.id), module: d.module }));
  return { running: engine.running, url: engine.url, managedBy: mode || 'cli', engine, services };
}

export default {
  name: 'status',
  summary: 'Show what is running',
  usage: '0to1 status [--json]',
  help: 'Exit code 0 when the engine runs, 1 when it does not.',
  async run(argv, ctx) {
    const { flags } = parseFlags(argv, { bool: ['json'] });
    const st = await collectStatus(ctx);
    if (flags.json) { console.log(JSON.stringify(st, null, 2)); return st.running ? 0 : 1; }
    const state = (s) => (s.running ? color.green('running') : color.dim('stopped'));
    const rows = [['NAME', 'STATE', 'PID', 'UPTIME', 'URL']];
    rows.push(['engine', st.engine.running && !st.engine.reachable ? color.yellow('running, no answer') : state(st.engine), st.engine.pid ?? '-', st.engine.uptime || '-', st.engine.url]);
    for (const s of st.services) rows.push([s.id, state(s), s.pid ?? '-', s.uptime || '-', '']);
    console.log(table(rows));
    if (st.managedBy !== 'cli') console.log(color.dim(`Managed by a service (${st.managedBy}).`));
    if (!st.running) console.log('\nTo start: 0to1 start');
    return st.running ? 0 : 1;
  },
};
