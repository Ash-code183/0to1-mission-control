// Chat memory setup. Idempotent: writes the shared folders and the two Claude settings files.
import { writeJson } from '../../cli/lib/fsutil.mjs';
import { memDirs } from './lib/roster.mjs';
import { buildSettings, ensureShared } from './lib/facts.mjs';

export async function setup(ctx) {
  const home = ctx.paths.root;
  const d = ensureShared(home);
  const shared = ctx.get('memory.shared') !== false;
  writeJson(d.settingsChat, buildSettings({ home, app: ctx.app, kind: 'chat', shared }));
  writeJson(d.settingsTask, buildSettings({ home, app: ctx.app, kind: 'task', shared }));
  ctx.log.ok(`Chat memory: ${shared ? `all chats share ${d.shared}` : 'shared folder is off (memory.shared = false); the chat roster stays on'}`);
  ctx.log.dim('  Import older memory folders once: 0to1 memory migrate --from-claude');
  ctx.log.dim('  Nightly tidy-up and chat summaries: 0to1 memory garden (see modules/memory/README.md)');
  return { settingsChat: d.settingsChat, settingsTask: d.settingsTask };
}

export { memDirs };
