// Telegram checks → [{name, ok, detail, fix}]. No network calls here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect, validate, tmuxSocket, ENTRY, GATEWAY_TOKEN } from './run.mjs';
import { needsBuild } from './setup.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function nodeOk(version = process.versions.node) {
  const [maj, min] = version.split('.').map(Number);
  return maj > 22 || (maj === 22 && min >= 13);
}

export async function doctor(ctx) {
  const c = collect(ctx, {});
  const out = [];
  out.push({ name: 'telegram bot token', ok: !!c.token, detail: c.token ? 'set' : 'missing', fix: '0to1 secret set TELEGRAM_BOT_TOKEN tools' });
  const errs = validate({ ...c, token: c.token || 'x', gatewayToken: '' });
  out.push({ name: 'telegram IDs', ok: errs.length === 0, detail: errs.length ? errs.join(' ') : `owner ${c.ownerId}, group ${c.groupId}`, fix: '0to1 config set telegram.ownerId <number> && 0to1 config set telegram.groupId <-100…>' });

  const gateway = ctx.secrets.has(GATEWAY_TOKEN);
  const same = gateway && c.token && c.gatewayToken === c.token;
  out.push({
    name: 'one reader per bot',
    ok: !same,
    warn: gateway && !same,
    detail: same ? 'the dashboard\'s built-in Telegram gateway uses the same bot token' : gateway ? 'the built-in gateway is on with another bot token' : 'the built-in gateway is off',
    fix: same ? `0to1 secret rm ${GATEWAY_TOKEN} && 0to1 restart` : undefined,
  });

  out.push({ name: 'node version', ok: nodeOk(), detail: `${process.versions.node} (needs 22.13 or newer)`, fix: 'Install Node.js 22.13 or newer' });
  const stale = needsBuild();
  out.push({
    name: 'telegram client build',
    ok: fs.existsSync(ENTRY) && !stale,
    detail: !fs.existsSync(ENTRY) ? 'not built' : stale ? 'older than the source' : 'built',
    fix: `cd ${HERE} && npm ci --include=dev && npm run build`,
  });
  const tmux = ctx.which('tmux');
  out.push({ name: 'tmux', ok: !!tmux, detail: tmux || 'not found', fix: 'brew install tmux / apt install tmux' });
  const sock = tmuxSocket({ engineHome: ctx.paths.engineHome, env: {} });
  out.push({ name: 'engine tmux socket', ok: true, warn: !fs.existsSync(sock), detail: fs.existsSync(sock) ? sock : `${sock} (not there: the dashboard is not running yet)`, fix: fs.existsSync(sock) ? undefined : '0to1 start' });
  return out;
}
