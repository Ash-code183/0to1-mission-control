import { renderPlaybook, installBlock, installLinks, uninstall, locations } from './lib/install.mjs';
import { tildify } from './lib/render.mjs';
import { doctor } from './doctor.mjs';

export default {
  name: 'playbook',
  summary: 'Render the founder playbook and connect it to Claude Code',
  usage: '0to1 playbook render | install | uninstall | status',
  help: 'render: write the playbook files from your settings.\ninstall: render, then add one block to ~/.claude/CLAUDE.md and the 0to1-*.md rule links.\nuninstall: remove that block and those links. The rendered files stay.',
  async run(argv, ctx) {
    const { log } = ctx;
    const sub = argv[0] || 'status';
    if (sub === 'render' || sub === 'install') {
      const r = renderPlaybook(ctx);
      for (const w of r.warnings) log.warn(w);
      for (const k of r.kept) log.warn(`You edited ${k}. Your file is kept. The new version is ${k}.new`);
      log.ok(`Playbook written to ${tildify(locations(ctx).out)}`);
      if (sub === 'install') {
        const block = installBlock(ctx);
        const links = installLinks(ctx);
        for (const s of links.skipped) log.warn(`${tildify(s)} exists and is not ours. Left as it is.`);
        log.ok(`CLAUDE.md block ${block}; ${links.linked.length} rule links`);
        return links.skipped.length ? 1 : 0;
      }
      return 0;
    }
    if (sub === 'uninstall') {
      const r = uninstall(ctx);
      log.ok(`Removed: ${r.block ? 'the CLAUDE.md block' : 'no block'}, ${r.links.length} rule links`);
      return 0;
    }
    if (sub === 'status') {
      const checks = await doctor(ctx);
      for (const c of checks) (c.ok ? log.ok : log.warn)(`${c.name}: ${c.detail}${c.ok ? '' : ` → ${c.fix}`}`);
      return checks.every((c) => c.ok) ? 0 : 1;
    }
    log.err(`Usage: ${this.usage}`);
    return 2;
  },
};
