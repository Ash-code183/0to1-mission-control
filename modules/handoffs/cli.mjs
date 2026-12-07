// `0to1 handoff …` — write and list notes for the human.
import path from 'node:path';
import { create, list, markDone, read, WHERE } from './lib/handoffs.mjs';

const USAGE = `Usage:
  0to1 handoff new <topic> --what "<one line>" --why "<one line>" [--from <id>]
                   [--step "<text>" [--laptop "<command>"] [--server "<command>"] [--browser "<url>"]]...
  0to1 handoff new <topic> < body.txt      (body: WHAT:, WHY:, blank line, numbered steps)
  0to1 handoff list [--done | --all] [--json]
  0to1 handoff show <file or topic>
  0to1 handoff done <file or topic>

A step holds one action. A command flag adds one command line to the step before it.
Never put a secret value in a handoff. Write the command that sets it, for example:
  --server "0to1 secret set NAME tools"`;

/** Who asks: explicit env, else the task or chat this process runs in, else "cli". */
export function defaultFrom(env = process.env, cwd = process.cwd()) {
  if (env.MC_FROM) return env.MC_FROM;
  if (env.MC_TASK_ID) return `task:${env.MC_TASK_ID}`;
  if (env.OCTOMUX_TASK_ID) return `task:${env.OCTOMUX_TASK_ID}`; // engine-internal
  if (env.MC_CHAT_ID) return `chat:${env.MC_CHAT_ID}`;
  if (env.OCTOMUX_CHAT_ID) return `chat:${env.OCTOMUX_CHAT_ID}`; // engine-internal
  const parts = path.resolve(cwd).split(path.sep);
  const i = parts.lastIndexOf('chats'); // a chat runs in <engine home>/chats/<id>
  if (i > 0 && parts[i + 1] && /^[A-Za-z0-9_-]{4,40}$/.test(parts[i + 1])) return `chat:${parts[i + 1]}`;
  return 'cli';
}

/** Parse `new` arguments. Order matters: command flags attach to the step before them. */
export function parseNewArgs(argv) {
  const out = { topic: [], what: '', why: '', from: '', steps: [], stdin: false };
  const value = (i, flag) => {
    if (argv[i + 1] === undefined) throw new Error(`${flag} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline;
    if (a.startsWith('--') && a.includes('=')) { inline = a.slice(a.indexOf('=') + 1); a = a.slice(0, a.indexOf('=')); }
    const take = () => (inline !== undefined ? inline : value(i++, a));
    if (a === '-' || a === '--stdin') out.stdin = true;
    else if (a === '--what') out.what = take();
    else if (a === '--why') out.why = take();
    else if (a === '--from') out.from = take();
    else if (a === '--step') out.steps.push({ text: take(), commands: [] });
    else if (a.startsWith('--') && WHERE.includes(a.slice(2))) {
      const command = take();
      if (!out.steps.length) out.steps.push({ text: 'Run this command.', commands: [] });
      out.steps.at(-1).commands.push({ where: a.slice(2), command });
    } else if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
    else out.topic.push(a);
  }
  out.topic = out.topic.join(' ');
  return out;
}

async function readAll(stream) {
  let s = '';
  stream.setEncoding?.('utf8');
  for await (const chunk of stream) s += chunk;
  return s;
}

function row(h) {
  const cmds = h.steps.reduce((n, s) => n + s.commands.length, 0);
  return `${h.status === 'done' ? 'done' : 'open'}  ${h.file}  ${h.what || '(no WHAT line)'}  [${h.steps.length} steps, ${cmds} commands, from ${h.from || '?'}]`;
}

export default {
  name: 'handoff',
  summary: 'Write and list notes for the human',
  usage: '0to1 handoff new <topic> | list | show <file> | done <file>',
  /** `io` is a test seam: { stdin, out(line), err(line), env, cwd, now } */
  async run(argv, ctx, io = {}) {
    const out = io.out ?? ((s) => console.log(s));
    const err = io.err ?? ((s) => console.error(s));
    const dir = ctx.paths.handoffs;
    const [sub, ...rest] = argv;
    try {
      if (sub === 'new') {
        const a = parseNewArgs(rest);
        if (!a.topic) { err('handoff new: give a topic.\n' + USAGE); return 2; }
        const from = a.from || defaultFrom(io.env, io.cwd);
        const stdin = io.stdin ?? process.stdin;
        let r;
        if (a.stdin || (!a.what && !stdin.isTTY)) {
          const text = await readAll(stdin);
          if (!text.trim()) { err('handoff new: the body on stdin is empty.\n' + USAGE); return 2; }
          r = create({ dir, topic: a.topic, text, what: a.what, why: a.why, from, now: io.now });
        } else {
          if (!a.what) { err('handoff new: give --what and --why, or pipe a body on stdin.\n' + USAGE); return 2; }
          r = create({ dir, topic: a.topic, what: a.what, why: a.why, from, steps: a.steps, now: io.now });
        }
        out(`${r.updated ? 'Updated' : 'Wrote'} handoff: ${r.file}`);
        out(`Tell the human: "waiting on you: ${r.file}".`);
        return 0;
      }
      if (sub === 'list' || sub === undefined) {
        const flags = new Set(rest);
        for (const f of flags) if (!['--done', '--all', '--json'].includes(f)) { err(`unknown option ${f}`); return 2; }
        const status = flags.has('--all') ? 'all' : flags.has('--done') ? 'done' : 'open';
        const items = list({ dir, status });
        if (flags.has('--json')) {
          out(JSON.stringify(items.map(({ text, path: _p, body, ...h }) => h), null, 2));
          return 0;
        }
        if (!items.length) out(status === 'open' ? 'No open handoffs.' : 'No handoffs.');
        for (const h of items) out(row(h));
        return 0;
      }
      if (sub === 'show') {
        if (!rest[0]) { err('handoff show: give a file name or topic.'); return 2; }
        const h = read({ dir, name: rest[0] });
        if (!h) { err(`No handoff named "${rest[0]}". Run: 0to1 handoff list --all`); return 1; }
        out(`# ${h.file} (${h.status})`);
        out(h.text.replace(/\n+$/, ''));
        return 0;
      }
      if (sub === 'done') {
        if (!rest[0]) { err('handoff done: give a file name or topic.'); return 2; }
        const r = markDone({ dir, name: rest[0] });
        out(`Done: ${r.file}`);
        return 0;
      }
      if (sub === 'help' || sub === '--help' || sub === '-h') { out(USAGE); return 0; }
      err(`unknown handoff command "${sub}".\n` + USAGE);
      return 2;
    } catch (e) {
      if (e.code === 'HANDOFF_NOT_FOUND') { err(`${e.message}. Run: 0to1 handoff list`); return 1; }
      err(e.message);
      return e.code === 'HANDOFF_SECRET' ? 3 : 1;
    }
  },
};
