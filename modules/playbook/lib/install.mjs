// Render the playbook into <home>/playbook and connect it to Claude Code as REAL FILES inside
// ~/.claude/rules/: 0to1-playbook.md (the founder harness) and 0to1-<rule>.md (one per rule).
// Why files, not an @import or symlinks: Claude Code treats a CLAUDE.md import or a rule file that
// resolves outside ~/.claude as an "external include" and stops every session at a security prompt
// ("Allow external CLAUDE.md file imports?") — an agent in a background terminal cannot answer it.
// Each file carries MARKER, so we only ever update or remove our own files. Older installs (an
// @import block in ~/.claude/CLAUDE.md, symlinked rules) are migrated away automatically.
// Everything here is idempotent, and uninstall removes only what install added.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, templateData, tildify } from './render.mjs';

const MODULE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TEMPLATES = path.join(MODULE_DIR, 'templates');
export const BLOCK_START = '<!-- 0to1:playbook:start (managed by 0to1 Mission Control; remove with: 0to1 playbook uninstall) -->';
export const BLOCK_END = '<!-- 0to1:playbook:end -->';
export const LINK_PREFIX = '0to1-';
const BLOCK_RE = /\n?<!-- 0to1:playbook:start[^\n]*-->\n[\s\S]*?<!-- 0to1:playbook:end -->\n?/;

export function locations(ctx) {
  const claudeDir = path.join(os.homedir(), '.claude');
  const out = path.join(ctx.paths.root, 'playbook');
  return {
    out,
    harness: path.join(out, 'CLAUDE.md'),
    rulesOut: path.join(out, 'rules'),
    claudeMd: path.join(claudeDir, 'CLAUDE.md'),
    claudeRules: path.join(claudeDir, 'rules'),
    stateFile: path.join(ctx.paths.state, 'playbook.json'),
  };
}

function listTemplates() {
  const rules = fs.readdirSync(path.join(TEMPLATES, 'rules')).filter((f) => f.endsWith('.md')).sort();
  return [{ rel: 'CLAUDE.md' }, ...rules.map((f) => ({ rel: path.join('rules', f) }))];
}

export function ruleNames() {
  return listTemplates().filter((t) => t.rel.startsWith('rules')).map((t) => path.basename(t.rel));
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function readState(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { rendered: {} }; }
}

function patchState(ctx, patch) {
  const { stateFile } = locations(ctx);
  write(stateFile, JSON.stringify({ ...readState(stateFile), ...patch }, null, 2) + '\n');
}

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, data, { mode: 0o644 });
  fs.renameSync(tmp, file);
}

/**
 * Render every template into <home>/playbook.
 * A rendered file that the user edited by hand is kept; the new version goes to <file>.new.
 * Returns { written, kept, warnings }.
 */
export function renderPlaybook(ctx) {
  const loc = locations(ctx);
  const data = templateData(ctx);
  const state = readState(loc.stateFile);
  state.rendered ??= {};
  const res = { written: [], kept: [], warnings: [] };
  for (const t of listTemplates()) {
    const { text, warnings } = render(fs.readFileSync(path.join(TEMPLATES, t.rel), 'utf8'), data);
    for (const w of warnings) res.warnings.push(`${t.rel}: unknown key {{${w}}} (left empty)`);
    const dest = path.join(loc.out, t.rel);
    const current = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
    const edited = current !== null && state.rendered[t.rel] && sha(current) !== state.rendered[t.rel] && current !== text;
    if (edited) {
      write(`${dest}.new`, text);
      res.kept.push(t.rel);
      continue;
    }
    if (current !== text) write(dest, text);
    if (fs.existsSync(`${dest}.new`)) fs.rmSync(`${dest}.new`);
    state.rendered[t.rel] = sha(text);
    res.written.push(t.rel);
  }
  write(loc.stateFile, JSON.stringify(state, null, 2) + '\n');
  return res;
}

export function blockText(ctx) {
  return `${BLOCK_START}\n@${tildify(locations(ctx).harness)}\n${BLOCK_END}\n`;
}

export function hasBlock(ctx) {
  const { claudeMd } = locations(ctx);
  return fs.existsSync(claudeMd) && BLOCK_RE.test(fs.readFileSync(claudeMd, 'utf8'));
}

/** Add (or refresh) the one marked block. Returns 'added' | 'updated' | 'unchanged'. */
export function installBlock(ctx) {
  const { claudeMd } = locations(ctx);
  const block = blockText(ctx);
  const before = fs.existsSync(claudeMd) ? fs.readFileSync(claudeMd, 'utf8') : '';
  let after, result;
  if (BLOCK_RE.test(before)) {
    after = before.replace(BLOCK_RE, (m) => (m.startsWith('\n') ? '\n' : '') + block);
    result = after === before ? 'unchanged' : 'updated';
  } else {
    const sep = before === '' ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    after = before + sep + block;
    result = 'added';
  }
  if (after !== before) {
    if (!fs.existsSync(claudeMd)) patchState(ctx, { createdClaudeMd: true });
    write(claudeMd, after);
  }
  return result;
}

/** Remove exactly the marked block. Returns true when a block was removed. */
export function removeBlock(ctx) {
  const { claudeMd } = locations(ctx);
  if (!fs.existsSync(claudeMd)) return false;
  const before = fs.readFileSync(claudeMd, 'utf8');
  if (!BLOCK_RE.test(before)) return false;
  const after = before.replace(BLOCK_RE, ''); // the block, the blank line we put before it, its own newline
  if (after.trim() === '' && readState(locations(ctx).stateFile).createdClaudeMd) {
    fs.rmSync(claudeMd); // we created the file and nothing else is in it
    patchState(ctx, { createdClaudeMd: false });
  } else write(claudeMd, after);
  return true;
}

export const MARKER = '<!-- managed by 0to1 Mission Control: rewritten by `0to1 playbook install`. Edit the source in your 0to1 home (playbook/), not this file. -->';

/** Insert MARKER, keeping a YAML front-matter block (--- … ---) first so Claude still reads it. */
export function withMarker(text) {
  if (text.startsWith('---\n')) {
    const end = text.indexOf('\n---\n', 4);
    if (end !== -1) return text.slice(0, end + 5) + MARKER + '\n' + text.slice(end + 5);
  }
  return MARKER + '\n' + text;
}

/** The files we place in ~/.claude/rules: [{name, src, dest}] */
export function ruleFiles(ctx) {
  const loc = locations(ctx);
  return [
    { name: 'playbook', src: loc.harness, dest: path.join(loc.claudeRules, `${LINK_PREFIX}playbook.md`) },
    ...ruleNames().map((name) => ({ name, src: path.join(loc.rulesOut, name), dest: path.join(loc.claudeRules, LINK_PREFIX + name) })),
  ];
}

/** A symlink from an older install that points into our playbook folder. */
function isLegacyLink(ctx, file) {
  try {
    if (!fs.lstatSync(file).isSymbolicLink()) return false;
    return path.resolve(path.dirname(file), fs.readlinkSync(file)).startsWith(locations(ctx).rulesOut + path.sep);
  } catch { return false; }
}

const isOurFile = (file) => {
  try { const st = fs.lstatSync(file); return st.isFile() && fs.readFileSync(file, 'utf8').includes(MARKER); } catch { return false; }
};

/** 'ok' | 'missing' | 'stale' (ours, outdated) | 'legacy' (old symlink) | 'foreign' (not ours) | 'no-source' */
export function fileState(ctx, f) {
  if (!fs.existsSync(f.src)) return 'no-source';
  let st;
  try { st = fs.lstatSync(f.dest); } catch { return 'missing'; }
  if (st.isSymbolicLink()) return isLegacyLink(ctx, f.dest) ? 'legacy' : 'foreign';
  if (!isOurFile(f.dest)) return 'foreign';
  return fs.readFileSync(f.dest, 'utf8') === withMarker(fs.readFileSync(f.src, 'utf8')) ? 'ok' : 'stale';
}

/** [{name, src, dest, state}] */
export function ruleStates(ctx) {
  return ruleFiles(ctx).map((f) => ({ ...f, state: fileState(ctx, f) }));
}

/** Write every rule file (and migrate an older install). A file that is not ours is never replaced. */
export function installRules(ctx) {
  const res = { written: [], unchanged: [], skipped: [], migrated: [] };
  fs.mkdirSync(locations(ctx).claudeRules, { recursive: true });
  if (removeBlock(ctx)) res.migrated.push('CLAUDE.md @import block');
  for (const f of ruleStates(ctx)) {
    if (f.state === 'ok') { res.unchanged.push(f.dest); continue; }
    if (f.state === 'foreign' || f.state === 'no-source') { res.skipped.push(f.dest); continue; }
    if (f.state === 'legacy') { fs.unlinkSync(f.dest); res.migrated.push(f.dest); }
    write(f.dest, withMarker(fs.readFileSync(f.src, 'utf8')));
    res.written.push(f.dest);
  }
  return res;
}

/** Remove our rule files (marker) and old symlinks named 0to1-*.md. Returns removed paths. */
export function removeRules(ctx) {
  const { claudeRules } = locations(ctx);
  const removed = [];
  if (!fs.existsSync(claudeRules)) return removed;
  for (const f of fs.readdirSync(claudeRules)) {
    if (!f.startsWith(LINK_PREFIX) || !f.endsWith('.md')) continue;
    const file = path.join(claudeRules, f);
    if (isOurFile(file) || isLegacyLink(ctx, file)) { fs.rmSync(file); removed.push(file); }
  }
  return removed;
}

/** Connected = every rule file current and no legacy @import block left. */
export function isConnected(ctx) {
  return !hasBlock(ctx) && ruleStates(ctx).every((f) => f.state === 'ok');
}

export function uninstall(ctx) {
  return { block: removeBlock(ctx), rules: removeRules(ctx) };
}
