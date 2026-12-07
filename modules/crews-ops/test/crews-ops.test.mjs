import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateManifest } from '../../../cli/lib/manifest.mjs';

const MOD = path.resolve(import.meta.dirname, '..');
const SKILLS = ['brand-studio', 'dispatch-cursor', 'explaining-like-karpathy', 'feedback-harness', 'github', 'llm-council'];

function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

test('manifest: valid, on by default, Cursor key is optional', () => {
  const m = validateManifest(JSON.parse(fs.readFileSync(path.join(MOD, 'module.json'), 'utf8')));
  assert.equal(m.default, true);
  assert.deepEqual(m.claude.skills, ['skills/*']);
  assert.deepEqual(m.requires.secrets.map((s) => [s.name, s.scope, s.required]), [['CURSOR_API_KEY', 'core', false]]);
});

test('the six skills ship, each with a matching name in its frontmatter', () => {
  assert.deepEqual(fs.readdirSync(path.join(MOD, 'skills')).sort(), SKILLS);
  for (const s of SKILLS) {
    const text = fs.readFileSync(path.join(MOD, 'skills', s, 'SKILL.md'), 'utf8');
    assert.match(text, new RegExp(`^---\\nname: ${s}\\n`), s);
    assert.match(text, /\ndescription:/, s);
  }
});

test('no backup files, no personal data, no engine name', () => {
  const banned = [
    new RegExp(['octo', 'mux'].join(''), 'i'), new RegExp(['mac', 'book|mac', '-mini'].join(''), 'i'), /\/(home|Users)\/[a-z][\w.-]*\//,
    /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/, /tailscale/i, /whatsapp/i, /copy-trade/i,
  ];
  for (const f of walk(MOD)) {
    assert.ok(!/\.bak|\/\._/.test(f), `backup file shipped: ${f}`);
    if (f.includes(`${path.sep}test${path.sep}`)) continue;
    const text = fs.readFileSync(f, 'utf8');
    for (const re of banned) assert.ok(!re.test(text), `${path.relative(MOD, f)} matches ${re}`);
  }
});

test('dispatch-cursor uses the 0to1 CLI; feedback-harness keeps SESSION.md', () => {
  const dc = fs.readFileSync(path.join(MOD, 'skills/dispatch-cursor/SKILL.md'), 'utf8');
  assert.match(dc, /0to1 task create --harness-id cursor/);
  const fh = fs.readFileSync(path.join(MOD, 'skills/feedback-harness/SKILL.md'), 'utf8');
  assert.match(fh, /~\/\.claude\/SESSION\.md/);
  assert.match(fh, /0to1 learn/);
});
