// `0to1 packs …` — optional community skill packs, installed from their own sources.
import { parseFlags, table } from '../../cli/commands/lib/args.mjs';
import { CATALOG, DROPPED, GROUPS, sourceText } from './lib/catalog.mjs';
import { customPack, findPack, installPack, listPacks, loadState, removePack, resolvePacks, setPrivate, updatePack, packDir } from './lib/install.mjs';

const USAGE = `Usage:
  0to1 packs list [--json]                     every pack, and which ones are installed
  0to1 packs info <id> [--json]                one pack: what it gives, source, licence
  0to1 packs add <id> [<id> ...]               install packs from the list
  0to1 packs add --git <url> --ref <tag> [--id <name>] [--yes]
                                               install your own pack from a git repository
  0to1 packs remove <id> [<id> ...]            remove what "add" installed
  0to1 packs update [<id> ...] [--ref <tag>]   update installed packs (all when no id is given)
  0to1 packs private <id> on|off               let private mode use a pack (off by default)

Packs are other people's work, with their own licences. Mission Control does not ship them.
It downloads a pack from its official source only when you add it.`;

/** Print what one install did. */
export function report(ctx, r) {
  ctx.log.ok(`${r.id}: ${r.detail}`);
  for (const s of r.skipped ?? []) ctx.log.warn(`  Not linked: ${s.link} (${s.reason}).`);
  for (const a of r.after ?? []) ctx.log.info(`  Next: ${a}`);
}

function printList(ctx, rows) {
  const groups = [...GROUPS, { id: 'own', title: 'Your own packs' }];
  for (const g of groups) {
    const packs = rows.filter((r) => r.group === g.id);
    if (!packs.length) continue;
    console.log(`\n${ctx.color.bold(g.title)}`);
    console.log(table(packs.map((r) => [
      `  ${r.id}`,
      r.installed ? ctx.color.green(r.outdated ? 'update ready' : 'installed') : '',
      r.gives,
    ])));
  }
  console.log(`\nAdd one: 0to1 packs add <id>      Details: 0to1 packs info <id>`);
}

function printInfo(ctx, r) {
  const rows = [
    ['Pack', `${r.title} (${r.id})`],
    ['What it gives', r.gives],
    ['When to use it', r.when || '-'],
    ['Source', sourceText(r)],
    ['Home page', r.homepage || '-'],
    ['Licence', r.license],
    ['Size', r.size || '-'],
    ['Private mode', r.type !== 'git' ? 'no (private mode has its own config)' : r.private === false ? 'no' : r.inPrivate ? 'on' : `allowed, off. Turn it on: 0to1 packs private ${r.id} on`],
    ['Installed', r.installed ? `yes${r.sha ? `, commit ${r.sha.slice(0, 12)}` : ''}${r.type === 'git' ? `, ${r.links} link(s), files in ${packDir(ctx.paths, r.id)}` : ''}` : 'no'],
  ];
  if (r.warn) rows.push(['Note', r.warn]);
  console.log(table(rows));
}

async function add(argv, ctx) {
  const { flags, rest } = parseFlags(argv, { bool: ['yes', 'json'], str: ['git', 'ref', 'id'], alias: { y: 'yes' } });
  let packs;
  if (flags.git) {
    if (rest.length) throw new Error('With --git, give one repository and no pack ids.');
    const pack = customPack({ url: flags.git, ref: flags.ref, id: flags.id });
    if (loadState(ctx.paths).packs[pack.id] && !findPack(ctx.paths, pack.id)?.custom) throw new Error(`"${pack.id}" is already installed. Choose another id with --id.`);
    if (!flags.yes) {
      console.log(`You are about to download ${flags.git} at "${flags.ref}" and link its skills and agents into ~/.claude.`);
      console.log('Skills and agents are instructions that your agents follow. Mission Control has not checked this repository.');
      console.log('Add it only if you trust its author. No script from the repository is run during the install.');
      if (!ctx.isInteractive()) throw new Error('This needs your confirmation. Run it in a terminal, or add --yes to confirm that you trust this repository.');
      if (!(await ctx.confirm('Do you trust this repository?', false))) { ctx.log.info('Nothing was installed.'); return 1; }
    }
    packs = [pack];
  } else {
    if (flags.ref || flags.id) throw new Error('--ref and --id belong to --git <url>.');
    if (!rest.length) throw new Error('Give a pack id. See the list: 0to1 packs list');
    packs = resolvePacks(ctx.paths, rest);
  }
  let failed = 0;
  const results = [];
  for (const pack of packs) {
    if (pack.warn && !flags.json) ctx.log.warn(pack.warn);
    try {
      const r = await installPack(ctx, pack);
      results.push({ ...r, ok: true });
      if (!flags.json) report(ctx, r);
    } catch (err) {
      failed++;
      results.push({ id: pack.id, ok: false, error: err.message });
      if (!flags.json) ctx.log.err(`${pack.id}: ${err.message}`);
    }
  }
  if (flags.json) console.log(JSON.stringify({ results }, null, 2));
  else if (failed < packs.length) ctx.log.dim('Agents that start from now on use the new packs.');
  return failed ? 1 : 0;
}

async function each(ids, fn, ctx, json) {
  let failed = 0;
  const results = [];
  for (const id of ids) {
    try {
      const r = await fn(id);
      results.push({ ...r, ok: true });
      if (!json) { ctx.log.ok(`${id}: ${r.detail}`); for (const l of r.left ?? []) ctx.log.warn(`  Left as it is (changed since the install): ${l}`); for (const s of r.skipped ?? []) ctx.log.warn(`  Not linked: ${s.link} (${s.reason}).`); }
    } catch (err) {
      failed++;
      results.push({ id, ok: false, error: err.message });
      if (!json) ctx.log.err(`${id}: ${err.message}`);
    }
  }
  if (json) console.log(JSON.stringify({ results }, null, 2));
  return failed ? 1 : 0;
}

export default {
  name: 'packs',
  summary: 'Add, remove and update community skill packs',
  usage: '0to1 packs list | info <id> | add <id>… | add --git <url> --ref <tag> | remove <id>… | update [<id>…] | private <id> on|off',
  async run(argv, ctx) {
    const [sub, ...args] = argv;
    try {
      if (!sub || sub === 'help' || sub === '--help' || sub === '-h') { console.log(USAGE); return 0; }
      if (sub === 'list' || sub === 'ls') {
        const { flags } = parseFlags(args, { bool: ['json', 'dropped'] });
        const rows = listPacks(ctx);
        if (flags.json) console.log(JSON.stringify({ packs: rows, dropped: DROPPED }, null, 2));
        else {
          printList(ctx, rows);
          if (flags.dropped) for (const d of DROPPED) console.log(`Left out: ${d.id} (${d.source}): ${d.reason}.`);
        }
        return 0;
      }
      if (sub === 'info' || sub === 'show') {
        const { flags, rest } = parseFlags(args, { bool: ['json'] });
        if (rest.length !== 1) throw new Error('Give one pack id.');
        const row = listPacks(ctx).find((r) => r.id === rest[0]);
        if (!row) throw new Error(`unknown pack: ${rest[0]}. See the list: 0to1 packs list`);
        if (flags.json) console.log(JSON.stringify(row, null, 2)); else printInfo(ctx, row);
        return 0;
      }
      if (sub === 'add' || sub === 'install') return await add(args, ctx);
      if (sub === 'remove' || sub === 'rm' || sub === 'uninstall') {
        const { flags, rest } = parseFlags(args, { bool: ['json'] });
        if (!rest.length) throw new Error('Give a pack id.');
        return await each(rest, (id) => removePack(ctx, id), ctx, flags.json);
      }
      if (sub === 'update' || sub === 'upgrade') {
        const { flags, rest } = parseFlags(args, { bool: ['json'], str: ['ref'] });
        const ids = rest.length ? rest : Object.keys(loadState(ctx.paths).packs);
        if (flags.ref && ids.length !== 1) throw new Error('--ref needs exactly one pack id.');
        if (!ids.length) { if (flags.json) console.log(JSON.stringify({ results: [] })); else ctx.log.info('No pack is installed.'); return 0; }
        return await each(ids, (id) => updatePack(ctx, id, { ref: flags.ref }), ctx, flags.json);
      }
      if (sub === 'private') {
        const [id, onOff] = args;
        if (!id || !['on', 'off'].includes(onOff)) throw new Error('Usage: 0to1 packs private <id> on|off');
        const now = setPrivate(ctx, id, onOff === 'on');
        ctx.log.ok(onOff === 'on' ? `Private mode can use "${id}" from its next start.` : `Private mode no longer uses "${id}".`);
        ctx.log.dim(`  Packs in private mode: ${now.join(', ') || 'none'}`);
        return 0;
      }
      throw new Error(`unknown subcommand "${sub}".\n${USAGE}`);
    } catch (err) {
      ctx.log.err(err.message);
      return 2;
    }
  },
};
export { CATALOG };
