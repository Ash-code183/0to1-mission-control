// Playbook setup: render the templates, then (with consent) connect them to Claude Code.
import { renderPlaybook, installBlock, installLinks, hasBlock, ruleLinks, locations } from './lib/install.mjs';
import { tildify } from './lib/render.mjs';

export async function setup(ctx) {
  const { log } = ctx;
  const loc = locations(ctx);
  const r = renderPlaybook(ctx);
  for (const w of r.warnings) log.warn(`playbook: ${w}`);
  for (const k of r.kept) log.warn(`playbook: you edited ${k}. Your file is kept. The new version is ${k}.new`);
  log.ok(`Playbook written to ${tildify(loc.out)} (${r.written.length} files)`);

  const connected = hasBlock(ctx) && ruleLinks(ctx).every((l) => l.state === 'ok');
  if (!connected) {
    log.info('The playbook works when Claude Code loads it. This adds:');
    log.info(`  - one marked block in ${tildify(loc.claudeMd)} that imports ${tildify(loc.harness)}`);
    log.info(`  - ${ruleLinks(ctx).length} links in ${tildify(loc.claudeRules)} named 0to1-*.md`);
    log.info('Your own text in these places is not changed. Undo with: 0to1 playbook uninstall');
    const yes = await ctx.confirm('Add the playbook to Claude Code?', true);
    if (!yes) {
      log.warn('Playbook not connected. Run later: 0to1 playbook install');
      return;
    }
  }
  const block = installBlock(ctx);
  const links = installLinks(ctx);
  for (const s of links.skipped) log.warn(`playbook: ${tildify(s)} exists and is not ours. Left as it is.`);
  log.ok(`Playbook connected (CLAUDE.md block ${block}, ${links.linked.length} rule links)`);
}
