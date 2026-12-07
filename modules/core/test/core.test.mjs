import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeEngineSettings } from '../setup.mjs';

test('writeEngineSettings merges one key and keeps the rest (0600)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-core-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ editor: 'vscode', harnesses: { cursor: { force: true } } }));
  const f = writeEngineSettings(dir, true);
  const doc = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(doc.editor, 'vscode');
  assert.equal(doc.harnesses.cursor.force, true);
  assert.equal(doc.harnesses['claude-code'].dangerouslySkipPermissions, true);
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  writeEngineSettings(dir, false);
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).harnesses['claude-code'].dangerouslySkipPermissions, false);
});

test('writeEngineSettings creates the file when missing', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-core-')), 'engine');
  const f = writeEngineSettings(dir, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { harnesses: { 'claude-code': { dangerouslySkipPermissions: true } } });
});
