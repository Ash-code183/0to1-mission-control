// Telegram setup. Idempotent: asks only for what is missing, checks the token only when a person is
// at the keyboard, and builds the client only after a yes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate, collect, ENTRY, GATEWAY_TOKEN } from './run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const STEPS = [
  'Make the bot: open @BotFather in Telegram, send /newbot, follow the questions. It gives you a token.',
  'Find your user ID: send any message to @userinfobot. It replies with a number.',
  'Make a group in Telegram. In the group settings, turn on Topics.',
  'Add your bot to the group and make it an admin with the "Manage Topics" right.',
  'Find the group ID: forward a message from the group to @userinfobot. The ID starts with -100.',
];

/** Ask Telegram who the token belongs to. → {ok, username?, error?}. The token is never logged. */
export async function checkToken(token, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(8000) });
    const body = await res.json();
    if (body?.ok && body.result?.username) return { ok: true, username: body.result.username };
    return { ok: false, error: body?.description || `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err).replace(/bot\d+:[\w-]+/g, 'bot[token]') };
  }
}

/** True when dist/ is missing or older than a source file. */
export function needsBuild(dir = HERE) {
  const entry = path.join(dir, 'dist', 'main.js');
  if (!fs.existsSync(entry) || !fs.existsSync(path.join(dir, 'node_modules', 'grammy'))) return true;
  const built = fs.statSync(entry).mtimeMs;
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).some((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).mtimeMs > built));
  return walk(path.join(dir, 'src'));
}

/** npm ci + build inside this module folder only. `run` is ctx.sh by default (inject in tests). */
export function build(ctx, run = ctx.sh) {
  for (const args of [['ci', '--include=dev', '--no-audit', '--no-fund'], ['run', 'build']]) {
    const r = run('npm', args, { cwd: HERE });
    if (r.code !== 0) return { ok: false, step: `npm ${args.join(' ')}`, detail: (r.stderr || r.stdout).trim().split('\n').slice(-3).join('\n') };
  }
  return { ok: true };
}

export async function setup(ctx, deps = {}) {
  const interactive = deps.interactive ?? ctx.isInteractive();
  const log = ctx.log;

  if (!ctx.secrets.has('TELEGRAM_BOT_TOKEN') || !ctx.get('telegram.ownerId') || !ctx.get('telegram.groupId')) {
    log.info('Telegram needs a bot, your user ID and a group with Topics:');
    STEPS.forEach((s, i) => log.info(`  ${i + 1}. ${s}`));
  }
  if (!ctx.secrets.has('TELEGRAM_BOT_TOKEN')) {
    const token = await ctx.ask('Telegram bot token', { secret: true, env: 'TELEGRAM_BOT_TOKEN', validate: (v) => (/^\d+:[\w-]{30,}$/.test(v) ? '' : 'a bot token looks like 123456789:AA…') });
    if (token) ctx.secrets.set('tools', 'TELEGRAM_BOT_TOKEN', token);
  }
  if (!ctx.get('telegram.ownerId')) {
    const v = await ctx.ask('Your Telegram user ID', { env: 'MC_TELEGRAM_OWNER_ID', validate: (x) => (/^[1-9]\d{3,}$/.test(x) ? '' : 'numbers only') });
    if (v) ctx.set('telegram.ownerId', v);
  }
  if (!ctx.get('telegram.groupId')) {
    const v = await ctx.ask('Telegram group ID', { env: 'MC_TELEGRAM_GROUP_ID', validate: (x) => (/^-100\d{5,}$/.test(x) ? '' : 'it starts with -100') });
    if (v) ctx.set('telegram.groupId', v);
  }

  const c = collect(ctx, {});
  const problems = validate(c);
  for (const p of problems) log.warn(p);
  if (ctx.secrets.has(GATEWAY_TOKEN)) {
    log.warn('The dashboard\'s built-in Telegram gateway is also configured. Do not run both on one bot: Telegram allows one reader per bot token.');
  }

  // Network check: only with a person at the keyboard.
  let bot = null;
  if (c.token && interactive) {
    bot = await checkToken(c.token, deps.fetch);
    if (bot.ok) log.ok(`Telegram accepts the token. Your bot is @${bot.username}.`);
    else log.warn(`Telegram did not accept the token (${bot.error}). Set a new one: 0to1 secret set TELEGRAM_BOT_TOKEN tools`);
  }

  // Build: needs a yes. Without a keyboard, MC_TELEGRAM_BUILD=1 is the yes.
  let built = !needsBuild(deps.dir);
  if (!built) {
    const cmd = `cd ${HERE} && npm ci --include=dev && npm run build`;
    const yes = interactive ? await (deps.confirm ?? ctx.confirm)('Build the Telegram client now? It downloads its npm packages into the module folder.', true) : process.env.MC_TELEGRAM_BUILD === '1';
    if (yes) {
      log.step('Building the Telegram client…');
      const r = build(ctx, deps.run);
      built = r.ok;
      if (r.ok) log.ok('Telegram client built.');
      else log.err(`Build failed at "${r.step}": ${r.detail}`);
    } else {
      log.warn(`The Telegram client is not built yet. Build it later: ${cmd}`);
    }
  }
  if (built && !problems.length) log.dim('  Start it with: 0to1 restart   Then send /help to your bot.');
  return { problems, bot, built };
}

export { ENTRY };
