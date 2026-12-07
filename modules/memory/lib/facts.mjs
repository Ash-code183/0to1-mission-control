// Shared facts (one markdown file per fact) and the MEMORY.md index. Stdlib only.
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, writeAtomic } from '../../../cli/lib/fsutil.mjs';
import { memDirs } from './roster.mjs';

// Claude Code loads the first 200 lines or 25 KB of MEMORY.md at session start, whichever comes first
// (docs: code.claude.com/docs/en/memory, "How it works"). We keep a margin below both.
export const INDEX_LIMIT_LINES = 200;
export const INDEX_LIMIT_BYTES = 25_000;
export const INDEX_KEEP_LINES = 180;
export const INDEX_KEEP_BYTES = 22_000;
export const INDEX_LINE_MAX = 220;
export const INDEX_FILE = 'MEMORY.md';
export const OVERFLOW_FILE = 'MEMORY-overflow.md';
export const TYPES = ['user', 'feedback', 'project', 'reference'];

const INDEX_HEADER = '# Shared memory index';

/** Parse the small YAML header we use: name, description, metadata.type (or a top-level type). */
export function parseFact(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const out = { name: '', description: '', type: '', body: m ? text.slice(m[0].length) : text, hasFrontmatter: !!m };
  if (!m) return out;
  let inMeta = false;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(\s*)([A-Za-z_][\w.-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const indent = kv[1].length;
    const key = kv[2];
    const val = kv[3].trim().replace(/^(["'])(.*)\1$/, '$2');
    if (indent === 0) inMeta = key === 'metadata';
    if (indent === 0 && key === 'name') out.name = val;
    else if (indent === 0 && key === 'description') out.description = val;
    else if (key === 'type' && (indent === 0 || inMeta)) out.type = val;
  }
  return out;
}

export function formatFact({ name, description, type = 'project', body = '' }) {
  const q = (s) => (/[:#]|^\s|\s$/.test(s) ? JSON.stringify(s) : s);
  return `---\nname: ${q(name)}\ndescription: ${q(description)}\nmetadata:\n  type: ${type}\n---\n\n${body.trim()}\n`;
}

export function normName(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** All fact files in a memory dir (not the index, not hidden files): [{file, base, name, description, type, mtimeMs, body}] */
export function listFacts(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const base of names.sort()) {
    if (!base.endsWith('.md') || base.startsWith('.') || base === INDEX_FILE || base === OVERFLOW_FILE) continue;
    const file = path.join(dir, base);
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    const f = parseFact(fs.readFileSync(file, 'utf8'));
    out.push({ file, base, name: f.name || base.slice(0, -3), description: f.description, type: f.type, mtimeMs: st.mtimeMs, body: f.body });
  }
  return out;
}

/** Target file of an index line like "- [Title](file.md) — hook". null for headings and free text. */
export function indexTarget(line) {
  const m = /\]\(([^)\s]+\.md)\)/.exec(line);
  return m ? m[1].replace(/^\.\//, '') : null;
}

export function indexLine(fact) {
  const hook = (fact.description || '').replace(/\s+/g, ' ').trim();
  const line = `- [${fact.name.replace(/[[\]]/g, '')}](${fact.base})${hook ? ` — ${hook}` : ''}`;
  return line.length > INDEX_LINE_MAX ? `${line.slice(0, INDEX_LINE_MAX - 1)}…` : line;
}

export function readIndex(dir) {
  try {
    return fs.readFileSync(path.join(dir, INDEX_FILE), 'utf8').split(/\r?\n/);
  } catch {
    return [];
  }
}

function writeIndex(dir, lines) {
  writeAtomic(path.join(dir, INDEX_FILE), lines.join('\n').replace(/\n+$/, '') + '\n');
}

export function indexStats(dir) {
  let text = '';
  try {
    text = fs.readFileSync(path.join(dir, INDEX_FILE), 'utf8');
  } catch { /* none */ }
  const lines = text ? text.replace(/\n$/, '').split('\n').length : 0;
  const bytes = Buffer.byteLength(text);
  return { lines, bytes, ok: lines <= INDEX_LIMIT_LINES && bytes <= INDEX_LIMIT_BYTES };
}

export function ensureShared(home) {
  const d = memDirs(home);
  ensureDir(d.shared);
  ensureDir(d.chats);
  if (!fs.existsSync(d.index)) writeIndex(d.shared, [INDEX_HEADER]);
  return d;
}

/**
 * Tidy the shared memory folder:
 *  1. facts with the same name → keep the newest, move the others to shared/.trash/<stamp>/ (nothing is deleted)
 *  2. index → one line per fact, no line for a missing file, a line for every fact file
 *  3. index → under the size Claude loads; lines that do not fit move to MEMORY-overflow.md (still searchable)
 */
export function garden(home, { now = new Date(), keepLines = INDEX_KEEP_LINES, keepBytes = INDEX_KEEP_BYTES } = {}) {
  const d = ensureShared(home);
  const report = { duplicates: [], removedLines: [], addedLines: [], overflow: [], lines: 0, bytes: 0 };

  // 1. duplicates by name
  const byName = new Map();
  for (const f of listFacts(d.shared)) {
    const k = normName(f.name);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(f);
  }
  const replaced = new Map(); // dropped base → kept base
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => b.mtimeMs - a.mtimeMs || a.base.localeCompare(b.base));
    const keep = group[0];
    const trash = ensureDir(path.join(d.shared, '.trash', now.toISOString().replace(/[:.]/g, '-')));
    for (const dup of group.slice(1)) {
      fs.renameSync(dup.file, path.join(trash, dup.base));
      replaced.set(dup.base, keep.base);
      report.duplicates.push({ name: keep.name, kept: keep.base, moved: dup.base });
    }
  }

  // 2. one line per existing fact
  const facts = listFacts(d.shared);
  const byBase = new Map(facts.map((f) => [f.base, f]));
  const seen = new Set();
  const head = [];
  const entries = [];
  for (const raw of readIndex(d.shared)) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    let target = indexTarget(line);
    if (!target) {
      if (line.startsWith('#') && !head.includes(line)) head.push(line);
      else if (!line.startsWith('#')) report.removedLines.push(line); // free text: not an index entry
      continue;
    }
    let text = line;
    if (replaced.has(target)) {
      target = replaced.get(target);
      text = indexLine(byBase.get(target));
    }
    if (!byBase.has(target) || seen.has(target)) {
      report.removedLines.push(line);
      continue;
    }
    seen.add(target);
    entries.push({ base: target, line: text.length > INDEX_LINE_MAX ? `${text.slice(0, INDEX_LINE_MAX - 1)}…` : text });
  }
  for (const f of facts) {
    if (seen.has(f.base)) continue;
    const line = indexLine(f);
    entries.push({ base: f.base, line });
    report.addedLines.push(line);
  }
  if (!head.length) head.push(INDEX_HEADER);

  // 3. size limit: the least recently changed facts leave the index first
  const size = (es) => Buffer.byteLength([...head, ...es.map((e) => e.line)].join('\n') + '\n');
  let kept = entries;
  if (head.length + kept.length > keepLines || size(kept) > keepBytes) {
    const order = [...entries].sort((a, b) => byBase.get(b.base).mtimeMs - byBase.get(a.base).mtimeMs);
    const keepSet = new Set();
    const acc = [];
    for (const e of order) {
      if (head.length + acc.length + 1 > keepLines || size([...acc, e]) > keepBytes) break;
      acc.push(e);
      keepSet.add(e.base);
    }
    kept = entries.filter((e) => keepSet.has(e.base));
    report.overflow = entries.filter((e) => !keepSet.has(e.base)).map((e) => e.line);
  }
  const overflowFile = path.join(d.shared, OVERFLOW_FILE);
  if (report.overflow.length) {
    writeAtomic(overflowFile, ['# Facts not in the index (too many to load at session start)', 'Find them with: 0to1 memory search "<words>"', ...report.overflow].join('\n') + '\n');
  } else if (fs.existsSync(overflowFile)) {
    fs.rmSync(overflowFile);
  }
  writeIndex(d.shared, [...head, ...kept.map((e) => e.line)]);
  Object.assign(report, indexStats(d.shared));
  return report;
}

/**
 * Import fact files from other memory folders into shared/. Copies only. Sources are never changed.
 * A fact is skipped when shared/ already has a fact with the same name. Safe to run again.
 */
export function migrate(home, fromDirs) {
  const d = ensureShared(home);
  const report = { copied: [], skipped: [], indexAdded: 0, missing: [] };
  const names = new Map(listFacts(d.shared).map((f) => [normName(f.name), f.base]));
  const lines = readIndex(d.shared).filter((l) => l.trim());
  const targets = new Set(lines.map(indexTarget).filter(Boolean));

  for (const raw of fromDirs) {
    const from = path.resolve(raw);
    if (from === path.resolve(d.shared)) continue;
    if (!fs.existsSync(from) || !fs.statSync(from).isDirectory()) {
      report.missing.push(from);
      continue;
    }
    const srcLines = new Map();
    for (const l of readIndex(from)) {
      const t = indexTarget(l);
      if (t && !srcLines.has(t)) srcLines.set(t, l.trimEnd());
    }
    for (const f of listFacts(from)) {
      const key = normName(f.name);
      if (names.has(key)) {
        report.skipped.push({ from: f.file, reason: `same name as ${names.get(key)}` });
        continue;
      }
      let base = f.base;
      for (let i = 2; fs.existsSync(path.join(d.shared, base)); i++) base = `${f.base.slice(0, -3)}-${i}.md`;
      fs.copyFileSync(f.file, path.join(d.shared, base));
      fs.utimesSync(path.join(d.shared, base), new Date(), new Date(f.mtimeMs));
      names.set(key, base);
      report.copied.push({ from: f.file, to: base });
      if (!targets.has(base)) {
        const src = srcLines.get(f.base);
        lines.push(src && base === f.base ? src : indexLine({ ...f, base }));
        targets.add(base);
        report.indexAdded++;
      }
    }
  }
  if (report.indexAdded) writeIndex(d.shared, lines);
  return report;
}

/** Per-folder memory dirs of an existing Claude config dir: <claudeDir>/projects/<slug>/memory. Skips anything under `exclude`. */
export function discoverMemoryDirs(claudeDir, { exclude = [] } = {}) {
  const root = path.join(claudeDir, 'projects');
  const out = [];
  let names;
  try {
    names = fs.readdirSync(root);
  } catch {
    return out;
  }
  for (const n of names.sort()) {
    const dir = path.join(root, n, 'memory');
    if (exclude.some((x) => x && (dir === x || dir.startsWith(x + path.sep)))) continue;
    if (fs.existsSync(dir) && listFacts(dir).length) out.push(dir);
  }
  return out;
}

/** The two `--settings` files the model shim adds. See the Claude Code hooks reference for the schema. */
export function buildSettings({ home, app, kind, shared = true, node = process.execPath }) {
  const d = memDirs(home);
  const hook = path.join(app, 'modules', 'memory', 'hooks', 'session-start.mjs');
  const q = (s) => `"${s.replace(/(["\\$`])/g, '\\$1')}"`;
  // Absolute node: agent terminals can be login shells whose PATH misses it.
  const cmd = (extra) => `${q(node)} ${q(hook)} --kind ${kind} --home ${q(home)}${extra}`;
  const settings = {};
  if (kind === 'chat' && shared) settings.autoMemoryDirectory = d.shared;
  settings.hooks = {
    SessionStart: [{
      matcher: 'startup|resume|clear|compact|fork',
      hooks: [{ type: 'command', command: cmd(''), timeout: 5 }],
    }],
    // Subagents never load auto memory (Claude Code docs, "Subagents": What loads at startup), but a
    // SubagentStart hook can add context to them: give them the shared index + roster.
    SubagentStart: [{
      hooks: [{ type: 'command', command: cmd(' --event subagent'), timeout: 5 }],
    }],
  };
  return settings;
}
