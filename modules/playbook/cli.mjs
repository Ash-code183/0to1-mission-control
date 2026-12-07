import { renderPlaybook, installRules, uninstall, locations } from './lib/install.mjs';
import { tildify } from './lib/render.mjs';
import { doctor } from './doctor.mjs';

export default {
  name: 'playbook',
  summary: 'Render the founder playbook and connect it to Claude Code',
  usage: '0to1 playbook render | install | uninstall | status',
  help: 'render: write the playbook files from your settings.\ninstall: render, then write the 0to1-*.md rule files into ~/.claude/rules.\nuninstall: remove those rule files. The rendered files stay.',
  async run(argv, ctx) {
    const { log } = ctx;
    const sub = argv[0] || 'status';
    if (sub === 'render' || sub === 'install') {
      const r = renderPlaybook(ctx);
      for (const w of r.warnings) log.warn(w);
      for (const k of r.kept) log.warn(`You edited ${k}. Your file is kept. The new version is ${k}.new`);
      log.ok(`Playbook written to ${tildify(locations(ctx).out)}`);
      if (sub === 'install') {
        const res = installRules(ctx);
        for (const s of res.skipped) log.warn(`${tildify(s)} exists and is not ours. Left as it is.`);
        log.ok(`${res.written.length + res.unchanged.length} rule files in place${res.migrated.length ? ` (moved ${res.migrated.length} item${res.migrated.length > 1 ? 's' : ''} from an older install)` : ''}`);
        return res.skipped.length ? 1 : 0;
      }
      return 0;
    }
    if (sub === 'uninstall') {
      const r = uninstall(ctx);
      log.ok(`Removed ${r.rules.length} rule files${r.block ? ' and an old CLAUDE.md block' : ''}`);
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
