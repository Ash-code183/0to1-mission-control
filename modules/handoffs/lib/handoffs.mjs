// Handoffs: short text notes for the human, one file per topic and day.
//   <home>/handoffs/YYYY-MM-DD-<topic>.txt      open
//   <home>/handoffs/done/YYYY-MM-DD-<topic>.txt done
// File format (plain text):
//   WHAT: one line
//   WHY: one line
//   FROM: chat or task id
//   <blank line>
//   1. Step text
//   [laptop] command to run on the laptop
//   [server] command to run on the server
//   [browser] https://page.to/open
// This file has no imports outside Node, so the CLI, the ops module and the engine plugin can all use it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const WHERE = ['laptop', 'server', 'browser'];
const FILE_RE = /^(\d{4}-\d{2}-\d{2})-([a-z0-9][a-z0-9-]*)\.txt$/;
const STEP_RE = /^\s*(\d+)[.)]\s+(.*)$/;
const TAG_RE = /^\s*\[(laptop|server|browser)\]\s*(.*)$/i;
const HEADER_RE = /^(WHAT|WHY|FROM):\s*(.*)$/;

/** Default handoff folder: <MC_HOME>/handoffs. */
export function handoffsDir(home = process.env.MC_HOME || '~/.0to1') {
  const root = home === '~' || home.startsWith('~/') ? path.join(os.homedir(), home.slice(1)) : home;
  return path.join(path.resolve(root), 'handoffs');
}

export function slugify(topic) {
  const s = String(topic ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  if (!s) throw new Error('topic needs at least one letter or digit');
  return s;
}

/** Local calendar date of `now` as YYYY-MM-DD. */
export function localDate(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

// ── Secret guard ───────────────────────────────────────────────────────────────────────────────
// A handoff is plain text that gets copied to a laptop and shown in a dashboard. It must never hold
// a secret value. These patterns catch the common shapes; a match refuses the write.
const SECRET_PATTERNS = [
  { type: 'private key block', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { type: 'API key (sk-…)', re: /\bsk-[A-Za-z0-9_-]{16,}/ },
  { type: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { type: 'Slack token', re: /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/ },
  { type: 'AWS access key id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { type: 'Telegram bot token', re: /\b\d{8,10}:[A-Za-z0-9_-]{30,}/ },
  { type: 'JSON web token', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
  { type: 'bearer token', re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/i },
  // NAME_KEY=…, TOKEN: … followed by a long base64/hex-looking value
  { type: 'value after KEY=/TOKEN=', re: /[A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Za-z0-9_]*["']?\s*[=:]\s*["']?[A-Za-z0-9+/_-]{20,}={0,2}/i },
];

/** → [{type, line}] — never the matched text. */
export function findSecrets(text) {
  const hits = [];
  String(text ?? '').split('\n').forEach((line, i) => {
    for (const { type, re } of SECRET_PATTERNS) if (re.test(line)) { hits.push({ type, line: i + 1 }); break; }
  });
  return hits;
}

export class HandoffSecretError extends Error {
  constructor(hits) {
    super(`refused: the text looks like it holds a secret (${hits.map((h) => `line ${h.line}: ${h.type}`).join('; ')}). ` +
      'Write the command that sets the secret, never the value. Example: 0to1 secret set NAME tools');
    this.name = 'HandoffSecretError';
    this.code = 'HANDOFF_SECRET';
    this.hits = hits;
  }
}

export function assertNoSecrets(text) {
  const hits = findSecrets(text);
  if (hits.length) throw new HandoffSecretError(hits);
}

// ── Format ─────────────────────────────────────────────────────────────────────────────────────
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function normWhere(w) {
  const v = String(w ?? '').toLowerCase();
  if (!WHERE.includes(v)) throw new Error(`unknown place "${w}" (use ${WHERE.join(', ')})`);
  return v;
}

/** steps: [{ text, commands: [{ where, command }] }] → file text. */
export function render({ what, why, from, steps = [], body = '' }) {
  const lines = [`WHAT: ${oneLine(what)}`, `WHY: ${oneLine(why)}`, `FROM: ${oneLine(from)}`, ''];
  steps.forEach((s, i) => {
    lines.push(`${i + 1}. ${oneLine(s.text)}`);
    for (const c of s.commands ?? []) {
      const cmd = String(c.command ?? '').trim();
      if (/[\r\n]/.test(cmd)) throw new Error('a command must be one line; add one command per line');
      if (cmd) lines.push(`[${normWhere(c.where)}] ${cmd}`);
    }
  });
  const extra = String(body ?? '').replace(/\r\n/g, '\n').trim();
  if (extra) lines.push(...(steps.length ? [''] : []), extra);
  return lines.join('\n').replace(/\n+$/, '') + '\n';
}

/** File text → { what, why, from, steps: [{ n, text, commands: [{ where, command }] }], body }. */
export function parse(text) {
  const out = { what: '', why: '', from: '', steps: [], body: '' };
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  for (; i < lines.length; i++) {
    const m = HEADER_RE.exec(lines[i]);
    if (m) out[m[1].toLowerCase()] = m[2].trim();
    else if (lines[i].trim() === '' && (out.what || out.why || out.from)) { i++; break; }
    else if (lines[i].trim() !== '') break;
  }
  const bodyLines = lines.slice(i);
  out.body = bodyLines.join('\n').trim();
  let step = null;
  let pending = null; // a tag on its own line applies to the lines that follow
  const ensure = () => step ?? (step = out.steps[out.steps.push({ n: out.steps.length + 1, text: '', commands: [] }) - 1]);
  for (const raw of bodyLines) {
    const line = raw.trimEnd();
    if (!line.trim()) { pending = null; continue; }
    const sm = STEP_RE.exec(line);
    if (sm) { step = { n: Number(sm[1]), text: sm[2].trim(), commands: [] }; out.steps.push(step); pending = null; continue; }
    const tm = TAG_RE.exec(line);
    if (tm) {
      const where = tm[1].toLowerCase();
      if (tm[2].trim()) ensure().commands.push({ where, command: tm[2].trim() });
      else pending = where;
      continue;
    }
    if (pending) ensure().commands.push({ where: pending, command: line.trim() });
    else { const s = ensure(); s.text = s.text ? `${s.text} ${line.trim()}` : line.trim(); }
  }
  return out;
}

// ── Files ──────────────────────────────────────────────────────────────────────────────────────
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Write a handoff. The same topic on the same day updates the same file (no -v2 copies).
 * Give either `steps` (and optional `body`), or `text` = a complete file body with WHAT/WHY/FROM lines.
 * → { file, path, updated }
 */
export function create({ dir = handoffsDir(), topic, what, why, from, steps, body, text, now = new Date() }) {
  const slug = slugify(topic);
  let content;
  if (text !== undefined) {
    const p = parse(text);
    const head = { what: oneLine(what) || p.what, why: oneLine(why) || p.why, from: oneLine(from) || p.from };
    content = render({ ...head, body: p.body });
    what = head.what; why = head.why; from = head.from;
  } else {
    content = render({ what, why, from, steps, body });
  }
  if (!oneLine(what)) throw new Error('WHAT is required: one line that says what the human must do');
  if (!oneLine(why)) throw new Error('WHY is required: one line that says why it is needed');
  if (!oneLine(from)) throw new Error('FROM is required: the chat or task id that asks');
  assertNoSecrets(content);
  const file = `${localDate(now)}-${slug}.txt`;
  const full = path.join(dir, file);
  const updated = fs.existsSync(full);
  writeAtomic(full, content);
  return { file, path: full, updated };
}

function describe(dir, file, status) {
  const full = path.join(status === 'done' ? path.join(dir, 'done') : dir, file);
  const m = FILE_RE.exec(file);
  const st = fs.statSync(full);
  const text = fs.readFileSync(full, 'utf8');
  return { file, path: full, status, date: m?.[1] ?? '', topic: m?.[2] ?? file.replace(/\.txt$/, ''), mtime: st.mtime.toISOString(), ...parse(text), text };
}

function names(folder) {
  try {
    return fs.readdirSync(folder, { withFileTypes: true })
      .filter((e) => e.isFile() && /^\d{4}-\d{2}-\d{2}-.+\.txt$/.test(e.name)).map((e) => e.name).sort();
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

/** status: 'open' (default) | 'done' | 'all'. Oldest first, open before done. */
export function list({ dir = handoffsDir(), status = 'open' } = {}) {
  const out = [];
  if (status !== 'done') for (const f of names(dir)) out.push(describe(dir, f, 'open'));
  if (status !== 'open') for (const f of names(path.join(dir, 'done'))) out.push(describe(dir, f, 'done'));
  return out;
}

/**
 * Find one handoff by file name, file name without ".txt", or topic (newest match wins).
 * Names with a path separator are refused. → { file, status } or null
 */
export function find({ dir = handoffsDir(), name, status = 'all' }) {
  const n = String(name ?? '').trim();
  if (!n || n.includes('/') || n.includes('\\') || n.includes('\0') || n.startsWith('.')) return null;
  const sets = [];
  if (status !== 'done') sets.push(['open', names(dir)]);
  if (status !== 'open') sets.push(['done', names(path.join(dir, 'done'))]);
  for (const [st, files] of sets) {
    const exact = files.find((f) => f === n || f === `${n}.txt`);
    if (exact) return { file: exact, status: st };
  }
  let slug;
  try { slug = slugify(n); } catch { return null; }
  for (const [st, files] of sets) {
    const byTopic = files.filter((f) => FILE_RE.exec(f)?.[2] === slug).at(-1);
    if (byTopic) return { file: byTopic, status: st };
  }
  return null;
}

export function read({ dir = handoffsDir(), name }) {
  const hit = find({ dir, name });
  return hit ? describe(dir, hit.file, hit.status) : null;
}

/** Move an open handoff to done/. → { file, path } ; throws when there is no such open handoff. */
export function markDone({ dir = handoffsDir(), name }) {
  const hit = find({ dir, name, status: 'open' });
  if (!hit) {
    const err = new Error(`no open handoff named "${name}"`);
    err.code = 'HANDOFF_NOT_FOUND';
    throw err;
  }
  const doneDir = path.join(dir, 'done');
  fs.mkdirSync(doneDir, { recursive: true, mode: 0o700 });
  const dest = path.join(doneDir, hit.file);
  fs.renameSync(path.join(dir, hit.file), dest);
  return { file: hit.file, path: dest };
}

/** Open handoffs as Markdown: one section per file, every command in its own code block. */
export function toMarkdown(items) {
  if (!items.length) return '_No open handoffs._';
  const fence = (cmd) => (cmd.includes('```') ? '~~~~' : '```');
  const parts = [];
  for (const h of items) {
    parts.push(`### ${h.what || h.topic}`, '', `\`${h.file}\`${h.from ? ` · from ${h.from}` : ''}`, '');
    if (h.why) parts.push(`Why: ${h.why}`, '');
    if (!h.steps.length && h.body) parts.push(h.body, '');
    h.steps.forEach((s, i) => {
      parts.push(`${i + 1}. ${s.text}`.trimEnd(), '');
      for (const c of s.commands) parts.push(`   Run on: **${c.where}**`, '', `   ${fence(c.command)}`, `   ${c.command}`, `   ${fence(c.command)}`, '');
    });
  }
  return parts.join('\n').trim();
}
