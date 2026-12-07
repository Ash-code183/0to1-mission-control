import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { prepDoc, prepSession, claudeStateFile, sessionSettings } from '../lib/session.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mc-session-'));

test('prepDoc: onboarding, theme, trust for exactly this folder; null when nothing changes', () => {
  const d = prepDoc({}, '/w/a');
  assert.equal(d.hasCompletedOnboarding, true);
  assert.equal(d.theme, 'dark');
  assert.equal(d.projects['/w/a'].hasTrustDialogAccepted, true);
  assert.equal(d.projects['/w/b'], undefined, 'other folders are not trusted');
  assert.equal(prepDoc(d, '/w/a'), null);
  const keep = prepDoc({ theme: 'light', other: 1, projects: { '/x': { y: 2 } } }, '/w/a');
  assert.equal(keep.theme, 'light', 'a user theme is kept');
  assert.equal(keep.other, 1);
  assert.deepEqual(keep.projects['/x'], { y: 2 });
});

test('prepSession writes $CLAUDE_CONFIG_DIR/.claude.json (0600) and keeps existing keys', () => {
  const dir = tmp();
  const env = { CLAUDE_CONFIG_DIR: dir, HOME: '/nonexistent' };
  assert.equal(claudeStateFile(env), path.join(dir, '.claude.json'));
  fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ userID: 'u1', numStartups: 3 }));
  const r = prepSession('/work/task1', env);
  assert.equal(r.changed, true);
  const doc = JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8'));
  assert.equal(doc.userID, 'u1');
  assert.equal(doc.numStartups, 3);
  assert.equal(doc.projects['/work/task1'].hasTrustDialogAccepted, true);
  assert.equal(fs.statSync(path.join(dir, '.claude.json')).mode & 0o777, 0o600);
  assert.equal(prepSession('/work/task1', env).changed, false);
});

test('prepSession never overwrites a state file it cannot parse', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, '.claude.json'), '{not json');
  const r = prepSession('/w', { CLAUDE_CONFIG_DIR: dir });
  assert.equal(r.changed, false);
  assert.ok(r.skipped);
  assert.equal(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8'), '{not json');
});

test('sessionSettings: base key always; memory hooks merged; stable file', () => {
  const dir = tmp();
  const plain = sessionSettings('plain', '', dir);
  assert.deepEqual(JSON.parse(fs.readFileSync(plain, 'utf8')), { skipDangerousModePermissionPrompt: true });
  const mem = path.join(dir, 'mem.json');
  fs.writeFileSync(mem, JSON.stringify({ autoMemoryDirectory: '/m', hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node session-start.mjs' }] }] } }));
  const f = sessionSettings('chat', mem, dir);
  const doc = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(doc.skipDangerousModePermissionPrompt, true);
  assert.equal(doc.autoMemoryDirectory, '/m');
  assert.match(JSON.stringify(doc.hooks), /session-start\.mjs/);
  const m1 = fs.statSync(f).mtimeMs;
  assert.equal(sessionSettings('chat', mem, dir), f);
  assert.equal(fs.statSync(f).mtimeMs, m1, 'unchanged content is not rewritten');
});

test('shim: an engine task session gets prep + merged session settings; a plain session does not', () => {
  const home = tmp();
  const app = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(path.join(app, 'modules', 'router', 'bin', 'claude'), path.join(bin, 'claude'));
  fs.chmodSync(path.join(bin, 'claude'), 0o755);
  const realDir = path.join(home, 'real');
  fs.mkdirSync(realDir);
  fs.writeFileSync(path.join(realDir, 'claude'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  const cfg = path.join(home, 'claudecfg');
  fs.mkdirSync(cfg);
  fs.mkdirSync(path.join(home, 'memory'));
  fs.writeFileSync(path.join(home, 'memory', 'settings-task.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node session-start.mjs' }] }] } }));
  const wt = path.join(home, 'wt');
  fs.mkdirSync(wt);
  // MC_NODE as `0to1 start` provides it (node need not be on a minimal PATH, e.g. CI runners)
  const env = { PATH: `${bin}:${realDir}:/usr/bin:/bin`, HOME: home, MC_HOME: home, MC_APP: app, CLAUDE_CONFIG_DIR: cfg, MC_NODE: process.execPath };
  const outTask = execFileSync(path.join(bin, 'claude'), ['-p', 'hi'], { cwd: wt, env: { ...env, OCTOMUX_TASK_ID: 't1' }, encoding: 'utf8' }); // engine-internal
  const settingsArg = outTask.split('\n')[outTask.split('\n').indexOf('--settings') + 1];
  assert.match(fs.readFileSync(settingsArg, 'utf8'), /skipDangerousModePermissionPrompt[\s\S]*session-start\.mjs|session-start\.mjs[\s\S]*skipDangerousModePermissionPrompt/);
  const state = JSON.parse(fs.readFileSync(path.join(cfg, '.claude.json'), 'utf8'));
  assert.equal(state.projects[fs.realpathSync(wt)]?.hasTrustDialogAccepted ?? state.projects[wt]?.hasTrustDialogAccepted, true);
  // a session the user starts themselves, outside the dashboard: untouched
  const cfg2 = path.join(home, 'cfg2');
  fs.mkdirSync(cfg2);
  const outPlain = execFileSync(path.join(bin, 'claude'), ['-p', 'hi'], { cwd: wt, env: { ...env, CLAUDE_CONFIG_DIR: cfg2 }, encoding: 'utf8' });
  assert.doesNotMatch(outPlain, /--settings/);
  assert.equal(fs.existsSync(path.join(cfg2, '.claude.json')), false);
});
