// Playbook setup: render the templates, then (with consent) connect them to Claude Code.
import { renderPlaybook, installRules, isConnected, ruleFiles, locations } from './lib/install.mjs';
import { tildify } from './lib/render.mjs';

export async function setup(ctx) {
  const { log } = ctx;
  const loc = locations(ctx);
  const r = renderPlaybook(ctx);
  for (const w of r.warnings) log.warn(`playbook: ${w}`);
  for (const k of r.kept) log.warn(`playbook: you edited ${k}. Your file is kept. The new version is ${k}.new`);
  log.ok(`Playbook written to ${tildify(loc.out)} (${r.written.length} files)`);

  if (!isConnected(ctx)) {
    log.info('The playbook works when Claude Code loads it. This adds:');
    log.info(`  - ${ruleFiles(ctx).length} rule files in ${tildify(loc.claudeRules)} named 0to1-*.md`);
    log.info('Your own files are not changed. Undo with: 0to1 playbook uninstall');
    const yes = await ctx.confirm('Add the playbook to Claude Code?', true);
    if (!yes) {
      log.warn('Playbook not connected. Run later: 0to1 playbook install');
      return;
    }
  }
  const res = installRules(ctx);
  for (const s of res.skipped) log.warn(`playbook: ${tildify(s)} exists and is not ours. Left as it is.`);
  if (res.migrated.length) log.ok(`playbook: moved an older install to rule files (${res.migrated.length} item${res.migrated.length > 1 ? 's' : ''})`);
  log.ok(`Playbook connected (${res.written.length + res.unchanged.length} rule files)`);
}
