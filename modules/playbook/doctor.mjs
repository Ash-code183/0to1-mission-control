// Playbook health: rendered files and the rule files in ~/.claude/rules.
import fs from 'node:fs';
import { locations, hasBlock, ruleStates } from './lib/install.mjs';
import { tildify } from './lib/render.mjs';

const DETAIL = {
  ok: 'current',
  missing: 'not installed',
  stale: 'outdated',
  legacy: 'old symlink (it triggers a Claude import prompt)',
  foreign: 'a file with this name exists and is not ours',
  'no-source': 'not rendered yet',
};

export async function doctor(ctx) {
  const loc = locations(ctx);
  const out = [];
  const rendered = fs.existsSync(loc.harness);
  out.push({ name: 'playbook: rendered', ok: rendered, detail: rendered ? tildify(loc.out) : 'not rendered yet', fix: '0to1 playbook render' });
  if (hasBlock(ctx)) {
    out.push({ name: 'playbook: old @import block', ok: false, detail: `${tildify(loc.claudeMd)} still imports the playbook; Claude asks about it in every session`, fix: '0to1 playbook install' });
  }
  for (const f of ruleStates(ctx)) {
    out.push({
      name: `playbook: rule ${f.name}`, ok: f.state === 'ok', detail: DETAIL[f.state] ?? f.state,
      fix: f.state === 'foreign' ? `Move ${tildify(f.dest)} away, then run: 0to1 playbook install` : '0to1 playbook install',
    });
  }
  return out;
}
