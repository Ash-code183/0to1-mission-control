// Render the playbook into <home>/playbook and connect it to Claude Code:
//   - one marked block in ~/.claude/CLAUDE.md that imports the rendered harness (`@path` import)
//   - one symlink per rule in ~/.claude/rules/0to1-<name>.md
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

function linkState(link, target) {
  let st;
  try { st = fs.lstatSync(link); } catch { return 'missing'; }
  if (!st.isSymbolicLink()) return 'foreign';
  return path.resolve(path.dirname(link), fs.readlinkSync(link)) === target ? 'ok' : 'other-link';
}

/** [{name, link, target, state: 'ok'|'missing'|'foreign'|'other-link'}] */
export function ruleLinks(ctx) {
  const loc = locations(ctx);
  return ruleNames().map((name) => {
    const link = path.join(loc.claudeRules, LINK_PREFIX + name);
    const target = path.join(loc.rulesOut, name);
    return { name, link, target, state: linkState(link, target) };
  });
}

/** Link every rendered rule. A file we did not create is never replaced. Returns { linked, skipped }. */
export function installLinks(ctx) {
  const res = { linked: [], skipped: [] };
  fs.mkdirSync(locations(ctx).claudeRules, { recursive: true });
  for (const l of ruleLinks(ctx)) {
    if (l.state === 'ok') { res.linked.push(l.link); continue; }
    if (l.state === 'foreign' || (l.state === 'other-link' && !isOurs(ctx, l.link))) { res.skipped.push(l.link); continue; }
    if (l.state === 'other-link') fs.unlinkSync(l.link);
    fs.symlinkSync(l.target, l.link);
    res.linked.push(l.link);
  }
  return res;
}

/** A symlink is ours when it points into any 0to1 playbook folder (.../playbook/rules/<name>). */
function isOurs(ctx, link) {
  try {
    const target = path.resolve(path.dirname(link), fs.readlinkSync(link));
    return target.startsWith(locations(ctx).rulesOut + path.sep);
  } catch { return false; }
}

/** Remove only symlinks named 0to1-*.md that point into our playbook folder. Returns removed paths. */
export function removeLinks(ctx) {
  const { claudeRules } = locations(ctx);
  const removed = [];
  if (!fs.existsSync(claudeRules)) return removed;
  for (const f of fs.readdirSync(claudeRules)) {
    if (!f.startsWith(LINK_PREFIX) || !f.endsWith('.md')) continue;
    const link = path.join(claudeRules, f);
    let st;
    try { st = fs.lstatSync(link); } catch { continue; }
    if (st.isSymbolicLink() && isOurs(ctx, link)) { fs.unlinkSync(link); removed.push(link); }
  }
  return removed;
}

export function uninstall(ctx) {
  return { block: removeBlock(ctx), links: removeLinks(ctx) };
}
