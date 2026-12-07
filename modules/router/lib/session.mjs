// Make sessions that the dashboard starts able to run unattended.
// A fresh Claude Code install opens a first-run wizard (theme picker), then asks "Do you trust this
// folder?", and in skip-permissions mode shows a one-time warning. An agent in a background terminal
// cannot answer any of these, so it waits forever. For sessions the dashboard starts — and only
// those — we answer them up front:
//   prepSession(cwd)     → Claude's own state file: onboarding done (once), a theme if none is set,
//                          and trust for exactly this folder.
//   sessionSettings(...) → a --settings file: skip the one-time skip-permissions warning, plus the
//                          chat-memory settings when present.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeAtomic, ensureDir } from '../../../cli/lib/fsutil.mjs';
import { mergeSettings } from './providers.mjs';

/** Claude Code's state file: $CLAUDE_CONFIG_DIR/.claude.json, else ~/.claude.json. */
export function claudeStateFile(env = process.env) {
  if (env.CLAUDE_CONFIG_DIR) return path.join(env.CLAUDE_CONFIG_DIR, '.claude.json');
  return path.join(env.HOME || os.homedir(), '.claude.json');
}

/** Pure: the changed document, or null when nothing needs to change. */
export function prepDoc(doc, cwd) {
  const out = structuredClone(doc && typeof doc === 'object' ? doc : {});
  let changed = false;
  if (out.hasCompletedOnboarding !== true) { out.hasCompletedOnboarding = true; changed = true; }
  if (!out.theme) { out.theme = 'dark'; changed = true; }
  out.projects ??= {};
  const proj = (out.projects[cwd] ??= {});
  if (proj.hasTrustDialogAccepted !== true) { proj.hasTrustDialogAccepted = true; changed = true; }
  if (proj.hasCompletedProjectOnboarding !== true) { proj.hasCompletedProjectOnboarding = true; changed = true; }
  return changed ? out : null;
}

export function prepSession(cwd, env = process.env) {
  const file = claudeStateFile(env);
  let doc = {};
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') return { file, changed: false, skipped: `unreadable: ${err.message}` }; // never clobber a file we cannot parse
  }
  const next = prepDoc(doc, path.resolve(cwd));
  if (!next) return { file, changed: false };
  // Claude also writes this file; re-read right before the write and apply our keys on top of the
  // newest copy, so a concurrent write by Claude is not lost.
  let latest = doc;
  try { latest = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* keep doc */ }
  writeAtomic(file, JSON.stringify(prepDoc(latest, path.resolve(cwd)) ?? latest, null, 2) + '\n', 0o600);
  return { file, changed: true };
}

export const BASE_SESSION_SETTINGS = { skipDangerousModePermissionPrompt: true };

/** Path of a --settings file = base settings (+ memory settings file if given). Rewritten only on change. */
export function sessionSettings(kind, memoryFile, stateDir) {
  let doc = { ...BASE_SESSION_SETTINGS };
  if (memoryFile) doc = mergeSettings(doc, JSON.parse(fs.readFileSync(memoryFile, 'utf8')));
  const body = JSON.stringify(doc, null, 2) + '\n';
  const file = path.join(ensureDir(stateDir, 0o700), `session-settings-${kind.replace(/[^a-z]/g, '')}.json`);
  let current = null;
  try { current = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
  if (current !== body) writeAtomic(file, body, 0o600);
  return file;
}
