// Shared by `0to1 setup` and `0to1 connect`: turn modules on, run their setup hooks and commands,
// write the engine plugin list and the Claude Code links. No questions of its own, except the one
// consent question for the links.
import { loadModules, enabledModules, importModuleFile } from '../../lib/manifest.mjs';
import { log } from '../../lib/log.mjs';
import { writeEngineManifest } from './enginefile.mjs';
import { wantedLinks, applyLinks, removeLinks, claudeDir } from './links.mjs';

export const envSet = (name) => process.env[name] !== undefined && process.env[name] !== '';

export function findModule(ctx, id) {
  return loadModules(ctx.app).find((m) => m.id === id) ?? null;
}

export function isEnabled(ctx, id) {
  return enabledModules(ctx.config, ctx.app).some((m) => m.id === id);
}

/**
 * Turn a module on, with the modules it needs.
 * → null when this install has no such module, else the ids that were off before (may be empty).
 */
export function enableModule(ctx, id) {
  const all = loadModules(ctx.app);
  if (!all.some((m) => m.id === id)) return null;
  const before = new Set(enabledModules(ctx.config, ctx.app).map((m) => m.id));
  const on = new Set(before);
  on.add(id);
  for (let changed = true; changed;) {
    changed = false;
    for (const m of all) if (on.has(m.id)) for (const dep of m.requires?.modules ?? []) {
      if (!on.has(dep) && all.some((x) => x.id === dep)) { on.add(dep); changed = true; }
    }
  }
  const added = [...on].filter((x) => !before.has(x));
  if (added.length) ctx.set('modules.enabled', all.filter((m) => on.has(m.id)).map((m) => m.id));
  return added;
}

/** Turn modules off again (used when a connect step did not finish). Required modules stay on. */
export function disableModules(ctx, ids) {
  if (!ids?.length) return;
  const off = new Set(ids);
  ctx.set('modules.enabled', (ctx.config.modules.enabled ?? []).filter((id) => !off.has(id)));
}

/**
 * Run a command that a module ships (for example `keys` of the private module), in this process.
 * → its exit code. Throws when the module or the command does not exist.
 */
export async function moduleCommand(ctx, moduleId, name, argv) {
  const m = findModule(ctx, moduleId);
  if (!m) throw new Error(`this install has no module "${moduleId}"`);
  for (const rel of m.commands ?? []) {
    const cmd = (await importModuleFile(m, rel)).default;
    if (cmd?.name === name && typeof cmd.run === 'function') {
      const code = await cmd.run(argv, ctx);
      return Number.isInteger(code) ? code : 0;
    }
  }
  throw new Error(`module "${moduleId}" has no command "${name}"`);
}

/** Run a module's setup hook. → what the hook returns (undefined when the module has no hook). */
export async function moduleSetup(ctx, moduleId) {
  const m = findModule(ctx, moduleId);
  if (!m) throw new Error(`this install has no module "${moduleId}"`);
  if (!m.setup) return undefined;
  const mod = await importModuleFile(m, m.setup);
  return (mod.setup ?? mod.default)(ctx);
}

/** A named export of a module file, or null when the module, the file or the export is missing. */
export async function moduleExport(ctx, moduleId, rel, name) {
  const m = findModule(ctx, moduleId);
  if (!m) return null;
  try { return (await importModuleFile(m, rel))[name] ?? null; } catch (err) {
    if (err.code === 'ERR_MODULE_NOT_FOUND') return null;
    throw err;
  }
}

/**
 * Run the setup hook of every enabled module. `skip` holds ids whose hook already ran in this
 * session; `only` limits the run to some ids. → the number of hooks that failed.
 */
export async function runHooks(ctx, { skip = new Set(), only = null } = {}) {
  let failed = 0;
  for (const m of enabledModules(ctx.config, ctx.app)) {
    if (!m.setup || skip.has(m.id) || (only && !only.has(m.id))) continue;
    try {
      const mod = await importModuleFile(m, m.setup);
      await (mod.setup ?? mod.default)(ctx);
      skip.add(m.id);
      log.ok(`${m.title} is set up.`);
    } catch (err) {
      failed++;
      log.err(`${m.title}: setup failed: ${err.message}`);
    }
  }
  return failed;
}

/** Write the engine plugin list from the enabled modules. */
export function writeManifest(ctx) {
  const res = writeEngineManifest(ctx.paths, enabledModules(ctx.config, ctx.app));
  log.ok(`Registered ${res.written.length} dashboard plugin(s).`);
  for (const s of res.skipped) log.warn(`Plugin "${s.id}" (module ${s.module}) left out: ${s.reason}.`);
}

/** Link agents, skills and rules of the enabled modules into ~/.claude. Asks for consent once. */
export async function syncLinks(ctx, state, { reconfigure = false, refresh = false } = {}) {
  const mods = enabledModules(ctx.config, ctx.app);
  const wanted = wantedLinks(mods);
  if (!wanted.length && state.linkConsent === undefined) return;
  if (!refresh && wanted.length && (state.linkConsent === undefined || reconfigure || envSet('MC_LINK_CLAUDE'))) {
    const count = (k) => wanted.filter((w) => w.kind === k).length;
    if (envSet('MC_LINK_CLAUDE')) state.linkConsent = process.env.MC_LINK_CLAUDE !== '0';
    else {
      console.log(`  Modules ship ${count('agents')} agent(s), ${count('skills')} skill(s) and ${count('rules')} rule(s) for Claude Code.`);
      console.log(`  Setup can link them into ${claudeDir()}. It never replaces a file of yours.`);
      state.linkConsent = await ctx.confirm(`  Link them into ${claudeDir()}?`, true);
    }
  }
  if (!state.linkConsent) {
    const r = removeLinks(ctx.paths);
    if (r.removed.length) log.ok(`Removed ${r.removed.length} link(s) from ${claudeDir()}.`);
    else log.dim('No links made in ~/.claude.');
    return;
  }
  const r = applyLinks(ctx.paths, mods, ctx.app);
  log.ok(`Claude Code links: ${r.created.length} new, ${r.kept.length} unchanged, ${r.removed.length} removed.`);
  for (const s of r.skipped) log.warn(`Not linked: ${s.link} (${s.reason}).`);
}

/**
 * After `0to1 connect` changed a module: run its setup hook, then refresh the plugin list and the
 * links. Asks nothing (the links follow the answer given during setup).
 */
export async function applyModules(ctx, state, ids, { hooksRun = new Set() } = {}) {
  const failed = await runHooks(ctx, { skip: hooksRun, only: new Set(ids) });
  writeManifest(ctx);
  if (state.linkConsent !== undefined) await syncLinks(ctx, state, { refresh: true });
  return failed;
}
