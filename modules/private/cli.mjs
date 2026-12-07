// `0to1 private …` — private-mode launcher and proxy control.
import fs from 'node:fs';
import path from 'node:path';
import { activeProvider, resolveModel } from './lib/models.mjs';
import { launch, privatePaths } from './lib/launcher.mjs';
import { up, down, status, isHealthy } from './lib/proxy.mjs';

const SUBCOMMANDS = ['up', 'down', 'status', 'egress', 'models', 'unpin', 'help'];

function listModels(ctx, prov) {
  const width = Math.max(...Object.keys(prov.models).map((n) => n.length), 4);
  for (const [name, spec] of Object.entries(prov.models)) {
    ctx.log.info(`  ${name.padEnd(width)}  ${spec.label || ''}${name === prov.defaultModel ? '  [default]' : ''}`);
  }
}

async function pickModel(ctx, prov) {
  const names = Object.keys(prov.models);
  if (!ctx.isInteractive() || names.length < 2) return prov.defaultModel;
  ctx.log.info('Private model (nothing is sent to your Claude account):');
  names.forEach((n, i) => ctx.log.info(`  ${i + 1}. ${n}  ${prov.models[n].label || ''}${n === prov.defaultModel ? '  [default]' : ''}`));
  const def = String(names.indexOf(prov.defaultModel) + 1);
  const ans = await ctx.ask(`Pick 1-${names.length}`, { default: def, validate: (v) => (names[Number(v) - 1] ? '' : 'not in the list') });
  return names[Number(ans) - 1];
}

async function runLauncher(argv, ctx) {
  const prov = activeProvider(ctx);
  if (!Object.keys(prov.models).length) {
    ctx.log.err('No private model is set. For your own endpoint run: 0to1 config set private.defaultModel <model id>');
    return 2;
  }
  let typed = argv[0];
  let rest = argv.slice(1);
  if (typed === undefined || typed.startsWith('-')) { typed = await pickModel(ctx, prov); rest = argv; }
  const model = resolveModel(prov, typed);
  if (!model) {
    ctx.log.err(`unknown private model "${typed}". Models:`);
    listModels(ctx, prov);
    return 2;
  }
  if (model.retiredFrom) console.error(`note: "${model.retiredFrom}" now means ${model.name}`);
  if (!(await isHealthy(ctx))) {
    ctx.log.err('The private proxy is not running. Run: 0to1 private up');
    return 1;
  }
  return launch(ctx, model, rest);
}

export default {
  name: 'private',
  summary: 'Start a private chat (no data to your Claude account) and control the private proxy',
  usage: '0to1 private [model] [claude args…] | up | down | status | egress [lines] | models | unpin [folder]',
  async run(argv, ctx) {
    const sub = SUBCOMMANDS.includes(argv[0]) ? argv[0] : null;
    try {
      if (!sub) return await runLauncher(argv, ctx);
      if (sub === 'help') { ctx.log.info(`usage: ${this.usage}`); return 0; }
      if (sub === 'models') { listModels(ctx, activeProvider(ctx)); return 0; }
      if (sub === 'up') {
        ctx.log.step('Starting the private proxy');
        const r = await up(ctx, { onTick: (i) => { if (i % 10 === 0) ctx.log.dim(`  waiting (${i}s)`); } });
        if (!r.healthy) { ctx.log.err(`The proxy did not answer after ${r.waitedSec}s (${r.runner}). See ${r.runner === 'docker' ? 'docker logs mc-private-proxy' : path.join(ctx.paths.logs, 'private-proxy.log')}`); return 1; }
        ctx.log.ok(`Private proxy is up (${r.runner}, ${r.waitedSec}s)`);
        return 0;
      }
      if (sub === 'down') { ctx.log.ok(down(ctx) ? 'Private proxy stopped' : 'Private proxy was not running'); return 0; }
      if (sub === 'status') {
        const s = await status(ctx);
        ctx.log.info(`provider   ${s.provider}`);
        ctx.log.info(`proxy      ${s.url}  ${s.healthy ? ctx.color.green('up') : ctx.color.red('down')}${s.runner ? `  (${s.runner})` : ''}`);
        ctx.log.info(`models     ${s.models.join(', ') || '(none)'}`);
        ctx.log.info(`default    ${s.defaultModel || '(none)'}`);
        ctx.log.info(`key chain  ${s.chain.join(' → ') || '(no key: run 0to1 keys add)'}`);
        return s.healthy ? 0 : 1;
      }
      if (sub === 'egress') {
        const n = Number(argv[1]) || 30;
        let text = '';
        try { text = fs.readFileSync(privatePaths(ctx).egressLog, 'utf8'); } catch { /* no log yet */ }
        ctx.log.info(text ? text.trimEnd().split('\n').slice(-n).join('\n') : 'no egress log yet');
        return 0;
      }
      if (sub === 'unpin') {
        const dir = path.resolve(argv[1] || process.cwd());
        const file = path.join(privatePaths(ctx).sticky, dir.replace(/[^A-Za-z0-9]/g, '-'));
        if (fs.existsSync(file)) { fs.rmSync(file); ctx.log.ok(`${dir} is no longer pinned to private mode`); } else ctx.log.info(`${dir} is not pinned`);
        return 0;
      }
    } catch (err) {
      ctx.log.err(err.message);
      return 1;
    }
    return 2;
  },
};
