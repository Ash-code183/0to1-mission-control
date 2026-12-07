// `0to1 memory …` — shared chat memory: facts, chat summaries, search.
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from '../../cli/lib/fsutil.mjs';
import { memDirs, recentChats, ago } from './lib/roster.mjs';
import { listFacts, garden, migrate, discoverMemoryDirs, indexStats, ensureShared, INDEX_LIMIT_LINES, INDEX_LIMIT_BYTES } from './lib/facts.mjs';
import { collectDocs, search } from './lib/search.mjs';
import { summarizeChats, claudeModel, claudeConfigDir, parseSince } from './lib/summarize.mjs';

const USAGE = `0to1 memory list [--chats] [--json]
0to1 memory search <words> [--limit N] [--json]
0to1 memory summarize [--since 24h|7d|<date>] [--all] [--limit N] [--dry-run] [--offline]
0to1 memory garden [--no-summarize] [--dry-run]
0to1 memory migrate --from <dir>... | --from-claude [--dry-run]`;

/** Split argv into flags and words. `multi` flags take every following word until the next flag. */
export function parseArgs(argv, { value = [], multi = [] } = {}) {
  const flags = {};
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { words.push(a); continue; }
    const eq = a.indexOf('=');
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (multi.includes(name)) {
      flags[name] ??= [];
      if (eq > 0) flags[name].push(a.slice(eq + 1));
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[name].push(argv[++i]);
    } else if (value.includes(name)) {
      flags[name] = eq > 0 ? a.slice(eq + 1) : argv[++i];
    } else flags[name] = true;
  }
  return { flags, words };
}

/** Chat labels from the local dashboard. Empty when it does not answer: the label then comes from the chat text. */
async function chatLabels(ctx) {
  try {
    const r = await ctx.engine.get('/api/chats', { timeoutMs: 2000 });
    if (r.status !== 200 || !Array.isArray(r.body)) return {};
    return Object.fromEntries(r.body.filter((c) => c?.id && c.label).map((c) => [c.id, String(c.label)]));
  } catch {
    return {};
  }
}

/** Exported for tests: `deps.callModel` and `deps.labels` replace the model and the dashboard call. */
export async function runSummarize(ctx, flags, deps = {}) {
  const model = ctx.get('memory.summarize') || 'haiku';
  let callModel = deps.callModel;
  if (!callModel && !flags['dry-run']) {
    const bin = ctx.which('claude');
    if (!bin) {
      ctx.log.err('The claude program is not on PATH. Install Claude Code, then run this again.');
      return { code: 1 };
    }
    callModel = claudeModel({ bin, cwd: ensureDir(path.join(ctx.paths.memory, '.summarizer')) });
  }
  const labels = deps.labels ?? (flags.offline ? {} : await chatLabels(ctx));
  const report = await summarizeChats(ctx.paths, {
    callModel, model, labels,
    since: parseSince(flags.since),
    all: !!flags.all,
    limit: flags.limit ? Number(flags.limit) : 20,
    dryRun: !!flags['dry-run'],
    claudeDir: deps.claudeDir,
  });
  const n = report.written.length;
  if (flags['dry-run']) ctx.log.info(`Would summarize ${n} chat(s): ${report.written.map((w) => w.id).join(', ') || 'none'}`);
  else ctx.log.ok(`Summarized ${n} chat(s) with ${model}. Unchanged: ${report.unchanged}. Private (skipped): ${report.skipped.length}.`);
  if (report.pending.length) ctx.log.warn(`${report.pending.length} more chat(s) wait for the next run (limit reached).`);
  for (const f of report.failed) ctx.log.warn(`${f.id}: ${f.error}`);
  return { code: report.failed.length && !n ? 1 : 0, report };
}

function printGarden(ctx, r) {
  for (const d of r.duplicates) ctx.log.info(`duplicate "${d.name}": kept ${d.kept}, moved ${d.moved} to shared/.trash/`);
  ctx.log.ok(`Index: ${r.lines} lines, ${r.bytes} bytes (Claude loads ${INDEX_LIMIT_LINES} lines or ${INDEX_LIMIT_BYTES / 1000} KB). ` +
    `Added ${r.addedLines.length}, removed ${r.removedLines.length}, moved to overflow ${r.overflow.length}.`);
}

export default {
  name: 'memory',
  summary: 'Shared memory for all chats: facts, chat summaries, search',
  usage: USAGE,
  async run(argv, ctx, deps = {}) {
    const [sub, ...rest] = argv;
    const home = ctx.paths.root;
    const d = memDirs(home);

    if (sub === 'list') {
      const { flags } = parseArgs(rest);
      const facts = listFacts(d.shared);
      const chats = recentChats(home, { limit: 1000 });
      if (flags.json) {
        console.log(JSON.stringify({ facts: facts.map(({ body, ...f }) => f), chats }, null, 2));
        return 0;
      }
      if (!flags.chats) {
        ctx.log.info(`Facts (${facts.length}) in ${d.shared}`);
        for (const f of facts) ctx.log.info(`  [${f.type || '?'}] ${f.name} — ${f.description || '(no description)'}  ${ctx.color.dim(f.base)}`);
        const s = indexStats(d.shared);
        ctx.log.dim(`  index: ${s.lines}/${INDEX_LIMIT_LINES} lines, ${s.bytes}/${INDEX_LIMIT_BYTES} bytes`);
      }
      ctx.log.info(`Chat summaries (${chats.length}) in ${d.chats}`);
      for (const c of flags.chats ? chats : chats.slice(0, 10)) ctx.log.info(`  ${c.label} (${c.id}) · ${ago(c.activeMs)} · ${c.summary}`);
      return 0;
    }

    if (sub === 'search') {
      const { flags, words } = parseArgs(rest, { value: ['limit', 'learnings'] });
      const query = words.join(' ').trim();
      if (!query) { ctx.log.err('Give one or more words. Example: 0to1 memory search "deploy token"'); return 2; }
      const hits = search(collectDocs(home, { learningsFile: flags.learnings }), query, { limit: flags.limit ? Number(flags.limit) : 8 });
      if (flags.json) { console.log(JSON.stringify(hits, null, 2)); return 0; }
      if (!hits.length) { ctx.log.info('No match.'); return 0; }
      for (const h of hits) {
        console.log(`${h.score.toFixed(2)}  [${h.kind}] ${h.file}`);
        if (h.snippet) console.log(`      ${h.snippet}`);
      }
      return 0;
    }

    if (sub === 'summarize') {
      const { flags } = parseArgs(rest, { value: ['since', 'limit'] });
      return (await runSummarize(ctx, flags, deps)).code;
    }

    if (sub === 'garden') {
      const { flags } = parseArgs(rest, { value: ['since', 'limit'] });
      let code = 0;
      if (!flags['no-summarize']) code = (await runSummarize(ctx, flags, deps)).code;
      if (flags['dry-run']) { ctx.log.info('Dry run: the index and fact files were not changed.'); return code; }
      printGarden(ctx, garden(home));
      return code;
    }

    if (sub === 'migrate') {
      const { flags } = parseArgs(rest, { multi: ['from'] });
      let from = flags.from ?? [];
      if (flags['from-claude']) from = [...from, ...discoverMemoryDirs(deps.claudeDir ?? claudeConfigDir(), { exclude: [d.privateDir, d.shared] })];
      if (!from.length) { ctx.log.err('Name the folders to import: 0to1 memory migrate --from <dir>...   (or --from-claude to find them)'); return 2; }
      if (flags['dry-run']) {
        for (const dir of from) ctx.log.info(`${dir}: ${fs.existsSync(dir) ? `${listFacts(dir).length} fact file(s)` : 'not found'}`);
        return 0;
      }
      ensureShared(home);
      const r = migrate(home, from);
      for (const m of r.missing) ctx.log.warn(`not a folder: ${m}`);
      ctx.log.ok(`Copied ${r.copied.length} fact(s) into ${d.shared}. Skipped ${r.skipped.length} (already there). The source folders were not changed.`);
      printGarden(ctx, garden(home));
      return 0;
    }

    console.log(USAGE);
    return sub && sub !== 'help' && sub !== '--help' ? 2 : 0;
  },
};
