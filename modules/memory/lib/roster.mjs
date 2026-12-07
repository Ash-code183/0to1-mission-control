// Roster of recent chats + shared index, for the SessionStart hook. Node builtins only: the hook must
// start fast (< 300 ms) and must never need the rest of the CLI.
import fs from 'node:fs';
import path from 'node:path';

/** Claude Code writes hook context over 10,000 characters to a file and shows only a preview. Stay under it. */
export const CONTEXT_MAX_CHARS = 9000;
const SUMMARY_MAX = 160;

/** Same rule Claude Code and the model shim use to name a folder: every non-alphanumeric character → "-". */
export function slug(dir) {
  return String(dir).replace(/[^A-Za-z0-9]/g, '-');
}

export function memDirs(home) {
  const root = path.join(home, 'memory');
  return {
    root,
    shared: path.join(root, 'shared'),
    chats: path.join(root, 'chats'),
    index: path.join(root, 'shared', 'MEMORY.md'),
    settingsChat: path.join(root, 'settings-chat.json'),
    settingsTask: path.join(root, 'settings-task.json'),
    engineChats: path.join(home, 'engine', 'chats'),
    stickyDir: path.join(home, 'private', 'sticky.d'),
    privateDir: path.join(home, 'private'),
  };
}

/** True when the folder is pinned to private mode (a marker file named after the folder's slug). */
export function isPrivateFolder(home, dir) {
  if (!dir) return false;
  try {
    return fs.existsSync(path.join(memDirs(home).stickyDir, slug(path.resolve(dir))));
  } catch {
    return false;
  }
}

/** Chat id when `cwd` is a chat folder (or inside one), else null. */
export function chatIdFromCwd(home, cwd) {
  if (!cwd) return null;
  const rel = path.relative(memDirs(home).engineChats, path.resolve(cwd));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep)[0] || null;
}

/** Parse a chat summary file: line 1 "# label", line 2 "chat: <id> | updated: <iso>", then "Key: value" lines. */
export function parseSummary(text, fallbackId = '') {
  const lines = String(text).split(/\r?\n/);
  const label = (lines[0] || '').replace(/^#\s*/, '').trim();
  const meta = lines[1] || '';
  const id = /chat:\s*([^\s|]+)/.exec(meta)?.[1] || fallbackId;
  const updated = /updated:\s*([^\s|]+)/.exec(meta)?.[1] || '';
  const summary = (lines.find((l) => /^Summary:/i.test(l)) || '').replace(/^Summary:\s*/i, '').trim();
  return { id, label: label || id, updated, summary };
}

export function ago(ms, now = Date.now()) {
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

function clip(s, n) {
  const one = String(s).replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

/** Recent chat summaries, newest first: [{id, label, summary, file, activeMs}] */
export function recentChats(home, { limit = 10, excludeId = null } = {}) {
  const d = memDirs(home);
  let names;
  try {
    names = fs.readdirSync(d.chats).filter((n) => n.endsWith('.md'));
  } catch {
    return [];
  }
  const rows = [];
  for (const n of names) {
    const file = path.join(d.chats, n);
    const id = n.slice(0, -3);
    if (id === excludeId) continue;
    try {
      const st = fs.statSync(file);
      rows.push({ id, file, mtimeMs: st.mtimeMs });
    } catch { /* gone */ }
  }
  rows.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const out = [];
  for (const r of rows.slice(0, Math.max(0, limit))) {
    try {
      const s = parseSummary(fs.readFileSync(r.file, 'utf8'), r.id);
      const t = Date.parse(s.updated);
      out.push({ id: r.id, label: s.label, summary: s.summary, file: r.file, activeMs: Number.isNaN(t) ? r.mtimeMs : t });
    } catch { /* unreadable: skip */ }
  }
  return out.sort((a, b) => b.activeMs - a.activeMs);
}

export function renderRoster(chats, { now = Date.now() } = {}) {
  if (!chats.length) return '';
  const lines = ['Recent chats (shared memory). Each line: label (id), last active, summary, summary file.'];
  for (const c of chats) {
    lines.push(`- ${clip(c.label, 60)} (${c.id}) · ${ago(c.activeMs, now)} · ${clip(c.summary || 'no summary yet', SUMMARY_MAX)} · ${c.file}`);
  }
  lines.push('Read a summary file for detail. Search all chats and saved facts with: 0to1 memory search "<words>"');
  return lines.join('\n');
}

/** The shared index, for sessions that do not load it natively (task workers keep per-repo memory). */
export function renderIndex(home, { maxLines = 200 } = {}) {
  const d = memDirs(home);
  let text;
  try {
    text = fs.readFileSync(d.index, 'utf8');
  } catch {
    return '';
  }
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, maxLines);
  if (!lines.length) return '';
  return [`Shared memory index (facts saved by other sessions). The files are in ${d.shared}. Read one when it is relevant.`, ...lines].join('\n');
}

/**
 * Context text for one session.
 *   kind 'chat' → roster only (Claude loads the shared MEMORY.md itself through autoMemoryDirectory)
 *   kind 'task' → roster + shared index
 * Returns '' when there is nothing to say, or when the folder is private.
 */
export function buildContext({ home, kind = 'chat', cwd = '', roster = 10, now = Date.now(), subagent = false }) {
  if (isPrivateFolder(home, cwd)) return '';
  const parts = [];
  const r = renderRoster(recentChats(home, { limit: roster, excludeId: chatIdFromCwd(home, cwd) }), { now });
  if (kind === 'task' || subagent) {  // subagents never load auto memory: always give them the index
    const idx = renderIndex(home);
    if (idx) parts.push(idx);
  }
  if (r) parts.push(r);
  let text = parts.join('\n\n');
  if (text.length > CONTEXT_MAX_CHARS) text = `${text.slice(0, CONTEXT_MAX_CHARS - 40)}\n… (cut: run 0to1 memory garden)`;
  return text;
}

/** The JSON a SessionStart hook prints to add context (Claude Code hooks reference, "SessionStart decision control"). */
export function hookOutput(additionalContext, hookEventName = 'SessionStart') {
  return { hookSpecificOutput: { hookEventName, additionalContext } };
}
