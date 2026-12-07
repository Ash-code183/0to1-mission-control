import { enabledModules } from '../lib/manifest.mjs';
import { log } from '../lib/log.mjs';
import { ENGINE_ID, stopProc, serviceDefs } from './lib/proc.mjs';
import { installedMode, controlService } from './lib/svc.mjs';

export async function stopAll(ctx) {
  const mode = installedMode(ctx);
  if (mode) {
    const r = controlService(ctx, 'stop', mode);
    if (r.needsSudo) { log.info('A system service runs Mission Control. Stop it with:'); for (const c of r.commands) console.log(`  ${c}`); return 1; }
    if (!r.ok) { log.err(`The service did not stop. ${r.detail}`); return 1; }
    log.ok('Stopped the service.');
    return 0;
  }
  let any = false;
  for (const def of serviceDefs(enabledModules(ctx.config, ctx.app), ctx.which)) {
    const r = await stopProc(ctx.paths, def.id);
    if (r.wasRunning) { any = true; log.ok(`Stopped ${def.id} (pid ${r.pid}).`); }
  }
  const r = await stopProc(ctx.paths, ENGINE_ID);
  if (r.wasRunning) { any = true; log.ok(`Stopped the engine (pid ${r.pid}).`); }
  if (!any) log.info('Mission Control is not running.');
  else log.dim('Agent terminals keep running. They come back when you start again.');
  return 0;
}

export default {
  name: 'stop',
  summary: 'Stop Mission Control',
  usage: '0to1 stop',
  async run(_argv, ctx) {
    return stopAll(ctx);
  },
};
