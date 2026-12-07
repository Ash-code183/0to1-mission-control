#!/usr/bin/env node
// Called by bin/claude (the model shim). Keeps JSON work out of bash.
//   shim-helper.mjs resolve <provider> <alias>   → line 1 "MODEL=<id>", then NAME=value env lines
//                                                  exit 3 = no such provider (shim passes through)
//   shim-helper.mjs merge-settings <ours> <theirs-file-or-json> → path of the merged file
// Output of `resolve` holds a key value. Only the shim reads it; it is never logged.
import { paths } from '../../../cli/lib/paths.mjs';
import { resolveRoute, writeMergedSettings, RouteError } from './providers.mjs';
import { prepSession, sessionSettings } from './session.mjs';

const [cmd, a, b] = process.argv.slice(2);
try {
  if (cmd === 'resolve') {
    const { model, env } = resolveRoute(a, b, paths());
    const lines = [`MODEL=${model}`, ...Object.entries(env).map(([k, v]) => `${k}=${v}`)];
    process.stdout.write(lines.join('\n') + '\n');
  } else if (cmd === 'merge-settings') {
    process.stdout.write(writeMergedSettings(a, b, paths()) + '\n');
  } else if (cmd === 'prep-session') {
    prepSession(a || process.cwd());
  } else if (cmd === 'session-settings') {
    process.stdout.write(sessionSettings(a || 'plain', b || '', paths().state) + '\n');
  } else {
    console.error('usage: shim-helper.mjs resolve <provider> <alias> | merge-settings <ours> <theirs> | prep-session <cwd> | session-settings <kind> [memory-file]');
    process.exit(64);
  }
} catch (err) {
  if (err instanceof RouteError && err.code === 'no-provider') process.exit(3);
  console.error(`model router: ${err.message}`);
  process.exit(2);
}
