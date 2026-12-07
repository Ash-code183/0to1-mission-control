// Core module setup. The CLI creates the home folders and writes the engine plugin list;
// here we make the folders the core plugins write into, and put `0to1` on the agents' PATH.
// Idempotent, asks nothing.
import fs from 'node:fs';
import path from 'node:path';

export async function setup(ctx) {
  for (const dir of [ctx.paths.handoffs, path.join(ctx.paths.handoffs, 'done'), ctx.paths.memory, ctx.paths.state, ctx.paths.bin]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  // Role prompts and skills tell agents to run `0to1 <subcommand>`. Agents get <home>/bin first on
  // PATH (engine env), which may differ from the user's shell PATH (e.g. under systemd), so the CLI
  // must be reachable there.
  linkCli(ctx);
}

export function linkCli(ctx) {
  const target = path.join(ctx.app, 'cli', 'bin', '0to1.mjs');
  const link = path.join(ctx.paths.bin, '0to1');
  let current = null;
  try { current = fs.readlinkSync(link); } catch { /* missing or not a link */ }
  if (current === target) return link;
  if (current !== null || !fs.existsSync(link)) {
    fs.rmSync(link, { force: true });
    fs.symlinkSync(target, link);
  } else {
    ctx.log?.warn?.(`${link} exists and is not our link; leaving it alone.`);
  }
  return link;
}
