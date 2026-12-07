#!/usr/bin/env node
// Private-chat memory bridge. Local only: no network, Node built-ins only, never fails a session.
//   --event session   SessionStart:  a READ-ONLY view of the normal chats' shared memory index.
//                                    (Private memory itself loads natively via autoMemoryDirectory.)
//   --event subagent  SubagentStart: subagents never load auto memory, so give them both indexes.
//   --event pretool   PreToolUse:    block any tool call that would write into the normal chats'
//                                    memory. Normal chats run on Claude; a private fact written there
//                                    would leave the machine. Exit 2 = blocked (stderr goes to the model).
// Arguments: --priv <private memory dir> --normal <normal shared memory dir> [--read-normal 0|1]
// Switches in <priv>: NO_NORMAL_READ (stop the read-only view), DISABLED (stop session/subagent context;
// the write guard always stays on).
// The guard reads the command text: it stops accidents and plain writes, it is not a sandbox.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX = 9000; // hook context over 10,000 characters is cut to a file preview

export function parseArgs(argv) {
  const get = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const exp = (p) => (p && (p === '~' || p.startsWith('~/')) ? path.join(os.homedir(), p.slice(1)) : p);
  return { event: get('--event'), priv: exp(get('--priv')), normal: exp(get('--normal')), readNormal: get('--read-normal') !== '0' };
}

const WRITE_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit)$/;
const WRITE_SHELL = /(>|\btee\b|\bcp\b|\bmv\b|\brm\b|\bsed\s+-i|\bln\b|\btouch\b|\bmkdir\b|\bchmod\b|\bdd\b|\binstall\b|\brsync\b|\bpython3?\b|\bnode\b|\bperl\b|\bruby\b)/;

/** Pure: should this tool call be blocked? */
export function isBlockedWrite(input, normalDir) {
  const ti = input?.tool_input || {};
  const hay = [ti.file_path, ti.path, ti.notebook_path, ti.command].filter(Boolean).join('\n');
  if (!hay || !normalDir) return false;
  const home = os.homedir();
  const forms = new Set([normalDir, path.dirname(normalDir)]);
  for (const f of [...forms]) {
    if (f.startsWith(home + path.sep)) { const rel = f.slice(home.length + 1); forms.add(`~/${rel}`); forms.add(`$HOME/${rel}`); forms.add(rel); }
  }
  const touches = [...forms].some((f) => hay.includes(f));
  if (!touches) return false;
  if (WRITE_TOOLS.test(input.tool_name || '')) return true;
  return input.tool_name === 'Bash' && WRITE_SHELL.test(ti.command || '');
}

function read(file, limit) {
  try { return fs.readFileSync(file, 'utf8').slice(0, limit).trim(); } catch { return ''; }
}

/** Pure-ish: the context text for an event ('' = nothing). */
export function contextFor({ event, priv, normal, readNormal }) {
  if (!priv || fs.existsSync(path.join(priv, 'DISABLED'))) return '';
  const normalOn = readNormal && normal && !fs.existsSync(path.join(priv, 'NO_NORMAL_READ'));
  const normalIdx = normalOn ? read(path.join(normal, 'MEMORY.md'), 6000) : '';
  const normalBlock = normalIdx
    ? `Read-only view of the NORMAL chats' shared memory (fact files in ${normal}; you may Read them). Never write, edit or delete there. Save new facts only to your own private memory (${priv}).\n${normalIdx}`
    : '';
  if (event === 'session') return normalBlock;
  if (event === 'subagent') {
    const p = read(path.join(priv, 'MEMORY.md'), 3000);
    const privBlock = p ? `Private memory shared by all private chats (index; fact files in ${priv}):\n${p}` : '';
    return [privBlock, normalBlock].filter(Boolean).join('\n\n');
  }
  return '';
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname);
if (isMain) {
  const a = parseArgs(process.argv.slice(2));
  let input = {};
  try { if (!process.stdin.isTTY) input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { /* none */ }
  try {
    if (a.event === 'pretool') {
      if (isBlockedWrite(input, a.normal)) {
        process.stderr.write(`Blocked: the normal chats' memory is read-only from a private chat (normal chats run on Claude, so a private fact there would leave this machine). Save it to your own memory instead: ${a.priv}\n`);
        process.exit(2);
      }
      process.exit(0);
    }
    const text = contextFor(a).slice(0, MAX);
    if (text) {
      const hookEventName = a.event === 'subagent' ? 'SubagentStart' : 'SessionStart';
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } }));
    }
  } catch { /* never break a session */ }
  process.exit(0);
}
