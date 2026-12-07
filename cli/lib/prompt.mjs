// Interactive prompts with a non-interactive mode for servers and CI.
// Non-interactive (MC_NONINTERACTIVE=1 or --yes): ask() returns `env` value if given, else `default`;
// a required answer with neither throws, naming the env var to set.
import readline from 'node:readline';

export function isInteractive() {
  return process.stdin.isTTY && process.env.MC_NONINTERACTIVE !== '1';
}

function readLine(question, { secret = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (secret) {
      const write = rl._writeToOutput?.bind(rl);
      rl._writeToOutput = (s) => {
        if (s.includes(question)) write?.(s);
        else if (s === '\r\n' || s === '\n') write?.(s);
      };
    }
    rl.question(question, (ans) => {
      rl.close();
      if (secret) process.stdout.write('\n');
      resolve(ans);
    });
  });
}

/**
 * ask('Telegram bot token', { secret:true, env:'TELEGRAM_BOT_TOKEN', required:false, default:'', choices:[...], validate })
 */
export async function ask(label, opts = {}) {
  const { default: def = '', env, secret = false, required = false, choices, validate } = opts;
  const fromEnv = env ? process.env[env] : undefined;
  if (!isInteractive()) {
    const v = fromEnv ?? def;
    if (required && !v) throw new Error(`${label}: no value. Set ${env || 'it'} or run setup interactively.`);
    if (v && validate) {
      const msg = validate(v);
      if (msg) throw new Error(`${label}: ${msg}`);
    }
    return v;
  }
  const hint = choices ? ` (${choices.join('/')})` : '';
  const shownDef = def && !secret ? ` [${def}]` : secret && def ? ' [keep current]' : '';
  for (;;) {
    const ans = (await readLine(`${label}${hint}${shownDef}: `, { secret })).trim();
    const v = ans || fromEnv || def;
    if (!v && required) { console.log('  required'); continue; }
    if (v && choices && !choices.includes(v)) { console.log(`  pick one of: ${choices.join(', ')}`); continue; }
    if (v && validate) {
      const msg = validate(v);
      if (msg) { console.log(`  ${msg}`); continue; }
    }
    return v;
  }
}

export async function confirm(label, def = true) {
  if (!isInteractive()) return def;
  const ans = (await readLine(`${label} ${def ? '[Y/n]' : '[y/N]'}: `)).trim().toLowerCase();
  if (!ans) return def;
  return ans === 'y' || ans === 'yes';
}
