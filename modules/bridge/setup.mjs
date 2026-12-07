// Bridge setup. Idempotent. It only checks and explains: pairing is a separate, interactive step.
import { laptopConfig, validateConfig, isConfigured, target } from './lib/bridge.mjs';

export async function setup(ctx) {
  const l = laptopConfig(ctx.config);
  if (!isConfigured(l)) {
    ctx.log.info('Laptop bridge: no laptop is paired yet. Run: 0to1 bridge pair');
    return { paired: false };
  }
  const errs = validateConfig(l);
  for (const e of errs) ctx.log.warn(e);
  if (!errs.length) ctx.log.ok(`Laptop bridge: paired with ${target(l)}. Handoff files go to ${l.handoffDir}.`);
  return { paired: !errs.length };
}
