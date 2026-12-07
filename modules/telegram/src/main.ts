import { loadConfig } from './config.js';
import { App } from './app.js';
import { redact } from './format.js';

const fail = (what: string, e: unknown) => console.error(`[telegram] ${what}: ${redact(e instanceof Error ? e.message : String(e))}`);

async function main() {
  const cfg = loadConfig();
  let stopping = false;
  const app: App = new App(cfg, {
    onFatal: e => { fail('fatal', e); void shutdown(1); },
  });
  async function shutdown(code: number) {
    if (stopping) return;
    stopping = true;
    try { await app.stop(); } catch (e) { fail('stop', e); }
    process.exit(code);
  }
  // A stray rejection must not kill the bot: log it (redacted) and keep running.
  process.on('unhandledRejection', e => fail('unhandled rejection', e));
  // An uncaught exception leaves state unknown: log and exit so systemd restarts us cleanly.
  process.on('uncaughtException', e => { fail('uncaught exception', e); process.exit(1); });
  process.on('SIGTERM', () => void shutdown(0));
  process.on('SIGINT', () => void shutdown(0));
  await app.start();
  console.log(`[telegram] started (group ${cfg.groupId ?? 'none'})`);
}

main().catch(e => { fail('startup', e); process.exit(1); });
