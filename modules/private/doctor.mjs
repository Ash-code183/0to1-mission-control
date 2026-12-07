import { activeProvider } from './lib/models.mjs';
import { keyChain } from './lib/pools.mjs';
import { pickRunner, isHealthy, proxyUrl } from './lib/proxy.mjs';
import { findRealClaude } from './lib/launcher.mjs';

export async function doctor(ctx) {
  const out = [];
  const py = ctx.which('python3');
  out.push({ name: 'python3 (network guard)', ok: !!py, detail: py || 'not found', fix: 'Install python3' });
  const runner = pickRunner(ctx);
  out.push({ name: 'proxy runner', ok: !!runner, detail: runner || 'need docker (running) or uv', fix: 'Install Docker or uv (https://docs.astral.sh/uv/)' });
  const real = findRealClaude(ctx);
  out.push({ name: 'claude program', ok: !!real, detail: real || 'not found on PATH', fix: 'Install Claude Code' });
  let prov;
  try { prov = activeProvider(ctx); } catch (err) {
    out.push({ name: 'private provider', ok: false, detail: err.message, fix: '0to1 config set private.provider venice' });
    return out;
  }
  if (prov.id === 'openai-compatible') out.push({ name: 'private endpoint', ok: !!prov.api, detail: prov.api || 'not set', fix: '0to1 config set private.endpoint <url>' });
  const chain = keyChain(ctx);
  // Private mode is optional until you add a key: warn, never fail.
  out.push({ name: 'private keys', ok: true, warn: chain.length === 0, detail: chain.length ? chain.map((l) => (l.kind === 'paid' ? 'paid' : l.slot)).join(' → ') : 'no key yet (private mode is off until you add one)', fix: '0to1 keys add' });
  const healthy = await isHealthy(ctx);
  out.push({ name: 'private proxy', ok: true, warn: !healthy, detail: healthy ? proxyUrl(ctx) : 'not running (it starts with: 0to1 private up)', fix: '0to1 private up' });
  return out;
}
