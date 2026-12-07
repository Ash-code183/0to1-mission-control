import fs from 'node:fs';
import { crewPaths, isCloned, listAgents } from './lib/crew.mjs';

export async function doctor(ctx) {
  const cp = crewPaths(ctx);
  const out = [];
  const cloned = isCloned(ctx);
  out.push({ name: 'video: crew downloaded', ok: cloned, detail: cloned ? `${listAgents(ctx).length} agents` : 'not downloaded', fix: '0to1 setup (turn on the video crew)' });
  if (!cloned) return out;
  const wrapped = fs.existsSync(cp.wrapper);
  out.push({ name: 'video: vk command for agents', ok: wrapped, detail: wrapped ? 'ready' : 'missing', fix: '0to1 setup' });
  const hasKey = ctx.secrets.has('VENICE_API_KEY');
  out.push({ name: 'video: VENICE_API_KEY', ok: hasKey, detail: hasKey ? 'set' : 'not set', fix: '0to1 secret set VENICE_API_KEY models' });
  if (fs.existsSync(cp.vk)) {
    const r = ctx.sh(wrapped ? cp.wrapper : cp.vk, ['doctor'], { timeout: 120000, env: { ...process.env, MC_HOME: ctx.paths.root } });
    const last = (r.stdout || r.stderr).trim().split('\n').filter(Boolean).slice(-1)[0] || '';
    out.push({ name: 'video: vk doctor', ok: r.code === 0, detail: r.code === 0 ? 'all parts ready' : last.slice(0, 160), fix: `bash ${cp.installer}   (then: vk doctor)` });
  } else {
    out.push({ name: 'video: vk doctor', ok: false, detail: 'vk not found in the crew folder', fix: '0to1 setup' });
  }
  return out;
}
