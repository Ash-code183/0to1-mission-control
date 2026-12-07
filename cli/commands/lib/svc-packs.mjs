// `0to1 connect packs` and setup step "packs": optional community skill packs and extra MCP servers.
// The work is in the packs module (modules/packs): the catalog and the installer. This file picks.
//
//   in a terminal   shows the catalog (recommended first), one line per pack. Answer with numbers or
//                   ids ("1 3 gstack"), Enter = the recommended set, s = skip.
//   unattended      MC_PACKS=id,id installs exactly those. "recommended" = the recommended set,
//                   "none" = no pack, and the step counts as done. An unknown id stops the step
//                   before anything is installed.
//
// Contract: runPacks(ctx, o) → { status, detail }; packsDone(ctx) → boolean.
import path from 'node:path';
import { readJson } from '../../lib/fsutil.mjs';
import { log, color } from '../../lib/log.mjs';
import { importModuleFile } from '../../lib/manifest.mjs';
import { envSet, findModule, isEnabled, enableModule } from './apply.mjs';

const res = (status, detail = '') => ({ status, detail });

/** At least one pack is installed, or the user decided on this step ("none"). */
export function packsDone(ctx) {
  const s = readJson(path.join(ctx.paths.state, 'packs.json'), {});
  return !!s.done || Object.keys(s.packs ?? {}).length > 0;
}

/**
 * Turn an answer into pack ids. `order` = the ids in the order shown (number 1 = order[0]).
 * '' → the recommended set; 's' / 'skip' → null; 'none' → []. Throws on a number or id that is not in the list.
 */
export function parseSelection(answer, order, recommended) {
  const a = String(answer ?? '').trim().toLowerCase();
  if (a === '' || a === 'recommended') return [...recommended];
  if (a === 's' || a === 'skip') return null;
  if (a === 'none' || a === '0') return [];
  const out = [];
  for (const tok of a.split(/[\s,]+/).filter(Boolean)) {
    let id = tok;
    if (/^\d+$/.test(tok)) {
      id = order[Number(tok) - 1];
      if (!id) throw new Error(`there is no number ${tok} in the list`);
    } else if (tok === 'recommended') { for (const r of recommended) if (!out.includes(r)) out.push(r); continue; }
    else if (!order.includes(tok)) throw new Error(`unknown pack: ${tok}. See the list: 0to1 packs list`);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

async function lib(ctx) {
  const m = findModule(ctx, 'packs');
  if (!m) return null;
  return { catalog: await importModuleFile(m, 'lib/catalog.mjs'), install: await importModuleFile(m, 'lib/install.mjs') };
}

function show(catalog, installed) {
  const order = [];
  for (const { group, packs } of catalog.grouped()) {
    console.log(`\n  ${color.bold(group.title)}`);
    for (const pk of packs) {
      order.push(pk.id);
      const mark = installed.has(pk.id) ? color.green(' (installed)') : '';
      console.log(`  ${String(order.length).padStart(2)}. ${pk.id}${mark}: ${pk.gives}`);
      console.log(color.dim(`      ${catalog.sourceText(pk)} · ${pk.license} · ${pk.size}`));
    }
  }
  return order;
}

export async function runPacks(ctx, o = {}) {
  const live = ctx.isInteractive();
  if (!findModule(ctx, 'packs')) return res(o.inSetup ? 'skipped' : 'pending', 'this install has no packs module');
  if (o.keepModules && !isEnabled(ctx, 'packs')) return res('skipped', 'the packs module is off (MC_MODULES)');
  const { catalog, install } = await lib(ctx);
  const state = install.loadState(ctx.paths);
  const installed = new Set(Object.keys(state.packs));
  const order = catalog.CATALOG.map((p) => p.id);
  const recommended = catalog.recommendedIds();

  let ids;
  if (!live) {
    if (!envSet('MC_PACKS')) return packsDone(ctx) ? res('done', installed.size ? `installed: ${[...installed].join(', ')}` : 'no packs (your choice)') : res('skipped', 'set MC_PACKS to a comma list of pack ids (see: 0to1 packs list), or to "recommended"');
    try { ids = parseSelection(process.env.MC_PACKS, order, recommended); } catch (err) {
      log.err(`MC_PACKS: ${err.message}`);
      return res(o.inSetup ? 'skipped' : 'pending', `MC_PACKS: ${err.message}. Nothing was installed.`);
    }
    if (ids === null) return res('skipped', 'MC_PACKS says skip');
  } else {
    console.log('  Skill packs teach agents new ways of working. Other authors make them; each has its own licence.');
    console.log('  Mission Control downloads a pack from its official source only when you pick it.');
    const shown = show(catalog, installed);
    console.log(`\n  ${color.dim(`Recommended set: ${recommended.join(', ')}. The MCP servers are never part of a set.`)}`);
    for (;;) {
      const ans = await ctx.ask('  Packs to add (numbers or ids; Enter = recommended, none = no pack, s = skip)');
      try { ids = parseSelection(ans, shown, recommended); break; } catch (err) { console.log(`  ${err.message}`); }
    }
    if (ids === null) return res('skipped', 'you skipped the skill packs');
  }

  if (!ids.length) { install.markDone(ctx.paths); return res('done', 'no packs (your choice)'); }
  const added = enableModule(ctx, 'packs');                       // so `0to1 packs …` exists
  if (added?.length) log.ok(`Turned on: ${added.join(', ')}.`);
  const ok = [];
  const failed = [];
  for (const pack of install.resolvePacks(ctx.paths, ids)) {
    if (pack.warn) log.warn(pack.warn);
    log.step(`${pack.title}: ${catalog.sourceText(pack)}`);
    try {
      const r = await (o.deps?.installPack ?? install.installPack)(ctx, pack);
      log.ok(`${pack.id}: ${r.detail}`);
      for (const s of r.skipped ?? []) log.warn(`  Not linked: ${s.link} (${s.reason}).`);
      for (const a of r.after ?? []) log.info(`  Next: ${a}`);
      ok.push(pack.id);
    } catch (err) {
      log.warn(`${pack.id}: ${err.message}`);
      failed.push(pack.id);
    }
  }
  if (!ok.length) return res(live ? 'pending' : 'skipped', `not installed: ${failed.join(', ')}. Try again: 0to1 packs add ${failed[0]}`);
  const out = res('done', `installed: ${ok.join(', ')}${failed.length ? `; not installed: ${failed.join(', ')} (try: 0to1 packs add ${failed[0]})` : ''}`);
  return failed.length ? { ...out, warn: true } : out;
}
