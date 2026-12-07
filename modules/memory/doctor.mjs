// Chat memory checks → [{name, ok, detail, fix}]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readJson } from '../../cli/lib/fsutil.mjs';
import { memDirs } from './lib/roster.mjs';
import { buildSettings, indexStats, INDEX_LIMIT_LINES, INDEX_LIMIT_BYTES } from './lib/facts.mjs';
import { stateFile } from './lib/summarize.mjs';

export async function doctor(ctx) {
  const home = ctx.paths.root;
  const d = memDirs(home);
  const shared = ctx.get('memory.shared') !== false;
  const out = [];

  for (const [kind, file] of [['chat', d.settingsChat], ['task', d.settingsTask]]) {
    let ok = false;
    let detail = 'missing';
    try {
      const have = readJson(file, null);
      if (have) {
        ok = JSON.stringify(have) === JSON.stringify(buildSettings({ home, app: ctx.app, kind, shared }));
        detail = ok ? file : 'out of date (the install folder or a setting changed)';
      }
    } catch (err) {
      detail = err.message;
    }
    out.push({ name: `memory settings (${kind})`, ok, detail, fix: '0to1 setup' });
  }

  out.push({ name: 'shared memory folder', ok: fs.existsSync(d.shared), detail: d.shared, fix: '0to1 setup' });

  const s = indexStats(d.shared);
  out.push({
    name: 'memory index size',
    ok: s.ok,
    detail: `${s.lines}/${INDEX_LIMIT_LINES} lines, ${s.bytes}/${INDEX_LIMIT_BYTES} bytes`,
    fix: '0to1 memory garden --no-summarize',
  });

  // The hook runs at the start of every session: it must be quick and silent on error.
  const hook = path.join(ctx.app, 'modules', 'memory', 'hooks', 'session-start.mjs');
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [hook, '--kind', 'task', '--home', home], { input: '{}', encoding: 'utf8', timeout: 5000 });
  const ms = Date.now() - t0;
  let valid = r.status === 0;
  if (valid && r.stdout.trim()) {
    try {
      valid = typeof JSON.parse(r.stdout).hookSpecificOutput?.additionalContext === 'string';
    } catch {
      valid = false;
    }
  }
  out.push({ name: 'session-start hook', ok: valid && ms < 1000, detail: `${ms} ms`, fix: 'Run: node modules/memory/hooks/session-start.mjs --kind task' });

  let last = '';
  try {
    last = readJson(stateFile(ctx.paths), {})?.lastRun || '';
  } catch { /* unreadable state: reported as never */ }
  const stale = !last || Date.now() - Date.parse(last) > 3 * 86_400_000;
  out.push({
    name: 'chat summaries',
    ok: true,
    detail: last ? `last run ${last}${stale ? ' (older than 3 days)' : ''}` : 'never run',
    fix: stale ? 'Schedule: 0to1 memory garden (see modules/memory/README.md)' : '',
  });
  return out;
}
