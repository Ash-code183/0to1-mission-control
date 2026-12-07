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
  await autonomy(ctx);
}

/**
 * Agents in background terminals cannot click "Allow" for each file edit or command. Ask once.
 * Yes → the engine starts Claude agents in skip-permissions mode (they act as this user, inside their
 * task folder). No → agents stop at every tool use until someone approves it in the dashboard.
 */
export async function autonomy(ctx) {
  let on = ctx.get('agents.autonomous');
  if (typeof on !== 'boolean') {
    ctx.log.info('Agents work in background terminals. They cannot stop to ask you before each file edit or command.');
    on = await ctx.confirm('Let agents work without asking for each action? (they run as your user; see docs/SECURITY.md)', true);
    ctx.set('agents.autonomous', on);
  }
  if (!on) ctx.log.warn('Agents will wait for your approval on each action. Approve in the dashboard, or run: 0to1 config set agents.autonomous true && 0to1 setup');
  writeEngineSettings(ctx.paths.engineHome, on);
  return on;
}

/** Merge our one key into the engine's settings.json (keeps every other key). */
export function writeEngineSettings(engineHome, autonomous) {
  const file = path.join(engineHome, 'settings.json');
  let doc = {};
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  doc.harnesses ??= {};
  doc.harnesses['claude-code'] ??= {};
  if (doc.harnesses['claude-code'].dangerouslySkipPermissions === autonomous) return file;
  doc.harnesses['claude-code'].dangerouslySkipPermissions = autonomous;
  fs.mkdirSync(engineHome, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  return file;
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
