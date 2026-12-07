import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { isBlockedWrite, contextFor } from '../hooks/memory-bridge.mjs';
import { privateSettings } from '../lib/launcher.mjs';
import { makeCtx } from '../../../cli/lib/ctx.mjs';

const BRIDGE = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'hooks', 'memory-bridge.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mc-bridge-'));

test('guard: writes into the normal memory are blocked; reads and private writes are allowed', () => {
  const normal = path.join(os.homedir(), '.0to1-test-x', 'memory', 'shared');
  const b = (tool_name, tool_input) => isBlockedWrite({ tool_name, tool_input }, normal);
  assert.equal(b('Write', { file_path: path.join(normal, 'x.md') }), true);
  assert.equal(b('Edit', { file_path: path.join(normal, 'MEMORY.md') }), true);
  assert.equal(b('Bash', { command: `echo hi >> ${normal}/MEMORY.md` }), true);
  assert.equal(b('Bash', { command: 'cp x ~/.0to1-test-x/memory/shared/' }), true, '~/ form');
  assert.equal(b('Bash', { command: 'python3 -c "open(\'$HOME/.0to1-test-x/memory/shared/a\',\'w\')"' }), true, '$HOME form');
  assert.equal(b('Bash', { command: `cat ${normal}/MEMORY.md` }), false, 'reading is fine');
  assert.equal(b('Read', { file_path: path.join(normal, 'x.md') }), false);
  assert.equal(b('Write', { file_path: '/tmp/private/memory/x.md' }), false);
});

test('context: session = read-only normal index; subagent = both; switches work', () => {
  const root = tmp();
  const priv = path.join(root, 'private', 'memory'); const normal = path.join(root, 'memory', 'shared');
  fs.mkdirSync(priv, { recursive: true }); fs.mkdirSync(normal, { recursive: true });
  fs.writeFileSync(path.join(priv, 'MEMORY.md'), '- private: OSPREY-9\n');
  fs.writeFileSync(path.join(normal, 'MEMORY.md'), '- normal: PELICAN-7\n');
  const s = contextFor({ event: 'session', priv, normal, readNormal: true });
  assert.match(s, /PELICAN-7/); assert.match(s, /read-only/i); assert.doesNotMatch(s, /OSPREY-9/);
  const sub = contextFor({ event: 'subagent', priv, normal, readNormal: true });
  assert.match(sub, /OSPREY-9/); assert.match(sub, /PELICAN-7/);
  assert.equal(contextFor({ event: 'session', priv, normal, readNormal: false }), '');
  fs.writeFileSync(path.join(priv, 'NO_NORMAL_READ'), '');
  assert.doesNotMatch(contextFor({ event: 'subagent', priv, normal, readNormal: true }), /PELICAN-7/);
  fs.writeFileSync(path.join(priv, 'DISABLED'), '');
  assert.equal(contextFor({ event: 'subagent', priv, normal, readNormal: true }), '');
});

test('hook process: valid JSON for session, exit 2 on a blocked write even when DISABLED', () => {
  const root = tmp();
  const priv = path.join(root, 'p'); const normal = path.join(root, 'n');
  fs.mkdirSync(priv); fs.mkdirSync(normal);
  fs.writeFileSync(path.join(normal, 'MEMORY.md'), '- normal fact\n');
  const out = execFileSync(process.execPath, [BRIDGE, '--event', 'session', '--priv', priv, '--normal', normal], { input: '{}', encoding: 'utf8' });
  assert.equal(JSON.parse(out).hookSpecificOutput.hookEventName, 'SessionStart');
  fs.writeFileSync(path.join(priv, 'DISABLED'), '');
  const r = spawnSync(process.execPath, [BRIDGE, '--event', 'pretool', '--priv', priv, '--normal', normal],
    { input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: path.join(normal, 'x.md') } }), encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /read-only/);
});

test('privateSettings: shared private memory + the three hooks with absolute node; opt-out of the normal view', () => {
  const home = tmp();
  const ctx = makeCtx({ home });
  const st = privateSettings(ctx, '/usr/bin/node');
  assert.equal(st.autoMemoryDirectory, path.join(ctx.paths.private, 'memory'));
  assert.deepEqual(Object.keys(st.hooks), ['SessionStart', 'SubagentStart', 'PreToolUse']);
  assert.match(st.hooks.PreToolUse[0].hooks[0].command, /^"\/usr\/bin\/node" ".*memory-bridge\.mjs" --event pretool/);
  assert.match(st.hooks.SessionStart[0].hooks[0].command, /--read-normal 1$/);
  ctx.set('private.readNormalMemory', false);
  assert.match(privateSettings(ctx, '/usr/bin/node').hooks.SessionStart[0].hooks[0].command, /--read-normal 0$/);
});
