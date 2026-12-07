import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { linkRoles } from '../../../cli/commands/lib/enginefile.mjs';
import { paths } from '../../../cli/lib/paths.mjs';

const DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ROLES = ['orchestrator', 'planner', 'coder', 'reviewer'];
const read = (f) => fs.readFileSync(f, 'utf8');

test('the four core roles exist with frontmatter whose name matches the file', () => {
  for (const r of ROLES) {
    const s = read(path.join(DIR, 'agents', `${r}.md`));
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(s);
    assert.ok(fm, `${r}: frontmatter`);
    assert.match(fm[1], new RegExp(`^name: ${r}$`, 'm'));
    assert.match(fm[1], /^description: .{20,}/m);
  }
});

test('coder embeds worker.md verbatim (one source of truth for task-worker rules)', () => {
  const coder = read(path.join(DIR, 'agents', 'coder.md'));
  const inner = /<!-- BEGIN worker rules -->\n([\s\S]*)\n<!-- END worker rules -->/.exec(coder);
  assert.ok(inner, 'markers present');
  assert.equal(inner[1].trimEnd(), read(path.join(DIR, 'worker.md')).trimEnd(), 'run: regenerate coder.md from worker.md');
});

test('roles are stack-neutral and on brand (no engine-internal names, ports or the engine\'s own stack)', () => {
  for (const r of ROLES) {
    const s = read(path.join(DIR, 'agents', `${r}.md`));
    for (const bad of [/localhost:7777/, /better-sqlite3/, /TypeScript\/React/, /nanoid/, /shadcn/, /vitest with NODE_ENV/, /xterm\.js/]) {
      assert.doesNotMatch(s, bad, `${r} mentions ${bad}`);
    }
    assert.doesNotMatch(s.replace(/<!--.*?-->/gs, ''), new RegExp(['oct', 'omux'].join(''), 'i'), `${r}: brand`); // engine-internal: brand-rule check
  }
});

test('reviewer keeps its 7 parallel sub-reviewers and tells each to learn the project first', () => {
  const s = read(path.join(DIR, 'agents', 'reviewer.md'));
  for (const sub of ['code-reviewer', 'security-reviewer', 'quality-reviewer', 'test-reviewer', 'perf-reviewer', 'dependency-reviewer', 'simplification-reviewer']) {
    assert.match(s, new RegExp(`^  ${sub}:$`, 'm'), `frontmatter has ${sub}`);
  }
  assert.ok((s.match(/learn this project's conventions/g) || []).length >= 6);
});

test('linkRoles with rolesOverride: our file replaces the engine role; the original is kept; idempotent', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-roles-'));
  const p = paths(home);
  const agents = path.join(p.engineHome, 'runtime', '9.9.9', 'plugin', 'agents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, 'reviewer.md'), 'ENGINE VERSION');
  const mod = { dir: DIR, roles: ROLES.map((r) => `agents/${r}.md`), rolesOverride: true };
  const r1 = linkRoles(p, [mod], path.resolve(DIR, '..', '..'));
  assert.equal(fs.readlinkSync(path.join(agents, 'reviewer.md')), path.join(DIR, 'agents', 'reviewer.md'));
  assert.equal(read(path.join(agents, 'reviewer.engine.md')), 'ENGINE VERSION', 'original kept for rollback');
  assert.ok(fs.lstatSync(path.join(agents, 'coder.md')).isSymbolicLink(), 'coder appears in the role menu');
  assert.equal(r1.linked.length, 4);
  const r2 = linkRoles(p, [mod], path.resolve(DIR, '..', '..'));
  assert.equal(r2.kept.length, 4, 'second run changes nothing');
  // a module WITHOUT rolesOverride never replaces an engine file
  fs.unlinkSync(path.join(agents, 'planner.md'));
  fs.writeFileSync(path.join(agents, 'planner.md'), 'ENGINE PLANNER');
  const r3 = linkRoles(p, [{ dir: DIR, roles: ['agents/planner.md'] }], path.resolve(DIR, '..', '..'));
  assert.equal(r3.skipped.length, 1);
  assert.equal(read(path.join(agents, 'planner.md')), 'ENGINE PLANNER');
});
