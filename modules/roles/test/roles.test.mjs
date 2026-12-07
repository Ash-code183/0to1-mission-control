import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateManifest } from '../../../cli/lib/manifest.mjs';

const MOD = path.resolve(import.meta.dirname, '..');
const worker = fs.readFileSync(path.join(MOD, 'worker.md'), 'utf8');

test('manifest: valid, on by default, order 10', () => {
  const m = validateManifest(JSON.parse(fs.readFileSync(path.join(MOD, 'module.json'), 'utf8')));
  assert.equal(m.id, 'roles');
  assert.equal(m.default, true);
  assert.equal(m.order, 10);
});

test('worker.md: under 120 lines and plain text (the shim passes it as one argument)', () => {
  assert.ok(worker.split('\n').length < 120, `${worker.split('\n').length} lines`);
  assert.ok(!worker.includes('\0'));
  assert.ok(Buffer.byteLength(worker) < 16000);
});

test('worker.md: covers every required topic', () => {
  for (const needle of [
    /definition of done/i, /not verified/, /test, lint and build/, /acceptance criteria/i, /constraints and non-goals/i,
    /pointers/i, /risks/i, /open questions/i, /0to1 recall/, /0to1 learn/, /0to1 handoff new/, /conclusion first/i,
    /\| Task \| Status \| Evidence \|/, /ASD-STE100/, /scope/i,
  ]) assert.match(worker, needle);
});

test('worker.md and README: brand rule (only the 0to1 CLI, no engine name)', () => {
  for (const f of ['worker.md', 'README.md']) {
    const text = fs.readFileSync(path.join(MOD, f), 'utf8');
    assert.ok(!new RegExp(['octo', 'mux'].join(''), 'i').test(text), f);
    assert.ok(!/\/(home|Users)\/[a-z]/.test(text), f);
  }
});
