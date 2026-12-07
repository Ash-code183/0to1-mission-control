// `0to1 keys …` — the key pool of the private provider.
import fs from 'node:fs';
import { activeProvider } from './lib/models.mjs';
import { addDailyKey, setPaidKey, pruneKeys, poolStatus, loadPools, poolOf, isExpired, parseUsage, usageReport, usageFile } from './lib/pools.mjs';
import { writeConfig, isHealthy, up } from './lib/proxy.mjs';

/** After the pool changed: write the proxy config again, and restart the proxy when it is running. */
async function refresh(ctx, { restart = true } = {}) {
  try { writeConfig(ctx); } catch (err) { ctx.log.warn(`proxy config not written: ${err.message}`); return; }
  if (!restart || !(await isHealthy(ctx))) return;
  ctx.log.step('Restarting the private proxy (running chats retry)');
  const r = await up(ctx);
  if (r.healthy) ctx.log.ok(`Private proxy is up (${r.waitedSec}s)`); else ctx.log.warn('The proxy did not answer. Run: 0to1 private status');
}

function checkProvider(ctx, argv) {
  const i = argv.findIndex((a) => a === '--provider' || a.startsWith('--provider='));
  if (i < 0) return;
  const want = argv[i].includes('=') ? argv[i].split('=')[1] : argv[i + 1];
  const prov = activeProvider(ctx);
  if (want && want !== prov.id) throw new Error(`the active private provider is "${prov.id}". Switch first: 0to1 config set private.provider ${want}`);
}

const fmt = (v, digits = 4) => (v === null || v === undefined ? '?' : Number(v).toFixed(digits));

async function add(argv, ctx) {
  checkProvider(ctx, argv);
  const daily = argv.includes('--daily');
  const prov = activeProvider(ctx);
  // Hidden input. Without a terminal, the value comes from the MC_NEW_KEY environment variable.
  const key = (await ctx.ask(`Paste the ${daily ? 'daily' : 'paid'} ${prov.label} key (input hidden)`, { secret: true, env: 'MC_NEW_KEY', required: true })).trim();
  const opts = { fetch: ctx.fetch };
  if (daily) {
    const r = await addDailyKey(ctx, key, opts);
    if (r.pruned.length) ctx.log.dim(`removed expired: ${r.pruned.join(', ')}`);
    if (r.duplicate) { ctx.log.info(`This key is already in the pool as ${r.slot}`); return 0; }
    ctx.log.ok(`Added ${r.slot} (…${r.hint})${r.balance !== null && r.balance !== undefined ? `, balance ${fmt(r.balance)} ${r.unit}` : ''}, expires ${r.expires}`);
  } else {
    const r = await setPaidKey(ctx, key, opts);
    ctx.log.ok(`Paid key saved as ${r.slot} (…${r.hint})${r.balance !== null ? `, balance ${fmt(r.balance, 2)} ${r.unit}` : ''}`);
  }
  await refresh(ctx, { restart: !argv.includes('--no-restart') });
  return 0;
}

function list(ctx) {
  const prov = activeProvider(ctx);
  const pool = poolOf(loadPools(ctx), prov.id);
  ctx.log.info(`${prov.label}: keys are spent in this order`);
  pool.slots.forEach((s, i) => ctx.log.info(`  ${i + 1}. ${s.name} …${s.hint ?? '?'}  added ${s.added}  expires ${s.expires}${isExpired(s.expires) ? '  [expired]' : ''}`));
  if (!pool.slots.length) ctx.log.info('  (no daily keys)');
  ctx.log.info(`  last: ${prov.paidKey} (paid)  ${ctx.secrets.has(prov.paidKey) ? 'set' : 'not set'}`);
  return 0;
}

async function balance(ctx) {
  const rows = await poolStatus(ctx, { fetch: ctx.fetch });
  if (!rows.length) { ctx.log.info('No keys. Add one: 0to1 keys add [--daily]'); return 0; }
  let total = 0;
  for (const r of rows) {
    const bal = r.error && r.balance === null ? `ERROR ${String(r.error).slice(0, 60)}` : `${fmt(r.balance)} ${r.unit}${r.error ? `  [${r.error}]` : ''}`;
    const left = r.lowPct === null ? '' : `  (${r.lowPct}% left)`;
    ctx.log.info(`  ${r.kind === 'paid' ? 'paid ' : 'daily'}  ${r.slot} …${r.hint}  ${bal}${left}${r.expiresAt ? `  expires ${r.expiresAt}` : ''}`);
    if (r.kind === 'daily' && r.balance) total += r.balance;
  }
  if (rows.some((r) => r.kind === 'daily')) ctx.log.info(`  total on daily keys: ${fmt(total)} ${rows.find((r) => r.kind === 'daily').unit}`);
  return 0;
}

function usage(ctx) {
  let text = '';
  try { text = fs.readFileSync(usageFile(ctx), 'utf8'); } catch { /* none yet */ }
  const rows = parseUsage(text);
  if (!rows.length) { ctx.log.info('No usage recorded yet.'); return 0; }
  const prov = activeProvider(ctx);
  const rep = usageReport(rows, { ledger: poolOf(loadPools(ctx), prov.id).ledger });
  ctx.log.info(`usage records: ${rep.records} (tokens and cost only; no conversation text is stored)`);
  for (const [title, pick] of [['by key', 'bySlot'], ['by model', 'byModel']]) {
    ctx.log.info(`\n== ${title} ==`);
    for (const win of ['today', '7d', '30d', 'all']) {
      const data = Object.entries(rep.windows[win][pick]).sort((a, b) => b[1].in + b[1].out - (a[1].in + a[1].out));
      ctx.log.info(`  [${win.padStart(5)}]${data.length ? '' : ' (none)'}`);
      for (const [k, a] of data) {
        const hit = a.in ? Math.round((100 * a.cached) / a.in) : 0;
        ctx.log.info(`      ${k.padEnd(32)} req=${String(a.n).padEnd(5)} in=${String(a.in).padEnd(9)} cached=${String(a.cached).padEnd(9)} (${hit}%) out=${String(a.out).padEnd(8)} $${a.cost.toFixed(4)}`);
      }
    }
  }
  return 0;
}

async function prune(argv, ctx) {
  const r = await pruneKeys(ctx, { fetch: ctx.fetch });
  for (const k of r.kept) ctx.log.dim(`  keep ${k.name}: ${k.note}`);
  if (!r.dropped.length) { ctx.log.info('Nothing to prune.'); return 0; }
  ctx.log.ok(`Removed: ${r.dropped.map((d) => `${d.name} (${d.reason})`).join(', ')}`);
  await refresh(ctx, { restart: !argv.includes('--no-restart') });
  return 0;
}

export default {
  name: 'keys',
  summary: 'Manage the key pool for private mode (daily keys first, paid key last)',
  usage: '0to1 keys add [--daily] [--provider venice] [--no-restart] | list | balance | usage | prune [--no-restart]',
  async run(argv, ctx) {
    const [sub, ...rest] = argv;
    try {
      if (sub === 'add') return await add(rest, ctx);
      if (sub === 'list' || sub === 'ls' || sub === undefined) return list(ctx);
      if (sub === 'balance') return await balance(ctx);
      if (sub === 'usage') return usage(ctx);
      if (sub === 'prune') return await prune(rest, ctx);
    } catch (err) {
      ctx.log.err(err.message);
      return 1;
    }
    ctx.log.info(`usage: ${this.usage}`);
    return 2;
  },
};
