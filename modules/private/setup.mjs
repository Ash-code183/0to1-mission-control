// Setup hook for private mode. Idempotent. It creates the private folders and files, and writes the
// proxy config when a key exists. It does not start the proxy: run `0to1 private up` for that.
import fs from 'node:fs';
import { ensureDir } from '../../cli/lib/fsutil.mjs';
import { activeProvider } from './lib/models.mjs';
import { privatePaths, writeSettings, writeMcpConfig, syncSkills } from './lib/launcher.mjs';
import { writeConfig, pickRunner } from './lib/proxy.mjs';
import { keyChain } from './lib/pools.mjs';

export async function setup(ctx) {
  const pp = privatePaths(ctx);
  for (const d of [pp.root, pp.claude, pp.memory, pp.sticky]) { ensureDir(d, 0o700); fs.chmodSync(d, 0o700); }
  writeSettings(ctx);
  await writeMcpConfig(ctx);
  let skills = [];
  try { skills = syncSkills(ctx); } catch (err) { ctx.log.warn(`private skills not linked: ${err.message}`); }
  ctx.log.ok(`Private mode folders ready in ${pp.root} (${skills.length} skill(s) linked)`);

  let prov;
  try { prov = activeProvider(ctx); } catch (err) { ctx.log.warn(err.message); return; }
  if (prov.id === 'openai-compatible' && !prov.api) {
    ctx.log.warn('Set your endpoint: 0to1 config set private.endpoint <url>, then: 0to1 config set private.defaultModel <model id>');
    return;
  }
  if (!keyChain(ctx).length) { ctx.log.info(`Private mode has no key yet. Add one: 0to1 keys add   (daily key: 0to1 keys add --daily)`); return; }
  try { writeConfig(ctx); } catch (err) { ctx.log.warn(`proxy config not written: ${err.message}`); return; }
  if (!pickRunner(ctx)) ctx.log.warn('Private mode needs docker (running) or uv to run its proxy. Install one of them.');
  else ctx.log.info('Start the private proxy with: 0to1 private up');
}
