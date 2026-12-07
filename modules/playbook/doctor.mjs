// Playbook health: rendered files, the CLAUDE.md block, the rule links.
import fs from 'node:fs';
import { locations, hasBlock, ruleLinks, blockText } from './lib/install.mjs';
import { tildify } from './lib/render.mjs';

export async function doctor(ctx) {
  const loc = locations(ctx);
  const out = [];
  const rendered = fs.existsSync(loc.harness);
  out.push({
    name: 'playbook: rendered', ok: rendered,
    detail: rendered ? tildify(loc.out) : 'not rendered yet', fix: '0to1 playbook render',
  });
  const block = hasBlock(ctx);
  const current = block && fs.readFileSync(loc.claudeMd, 'utf8').includes(blockText(ctx));
  out.push({
    name: 'playbook: CLAUDE.md block', ok: !!current,
    detail: !block ? `no 0to1 block in ${tildify(loc.claudeMd)}` : current ? 'present' : 'present, but it points to another folder',
    fix: '0to1 playbook install',
  });
  for (const l of ruleLinks(ctx)) {
    const targetOk = l.state === 'ok' && fs.existsSync(l.target);
    out.push({
      name: `playbook: rule ${l.name}`, ok: targetOk,
      detail: l.state === 'ok' ? (targetOk ? 'linked' : 'linked, but the rendered file is missing')
        : l.state === 'missing' ? 'not linked' : 'a file with this name exists and is not ours',
      fix: l.state === 'foreign' || l.state === 'other-link' ? `Move ${tildify(l.link)} away, then run: 0to1 playbook install` : '0to1 playbook install',
    });
  }
  return out;
}
