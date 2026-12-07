import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../lib/paths.mjs';
import { expandGlob, wantedLinks, applyLinks, removeLinks, linksFile, markedRule, RULE_MARKER } from '../commands/lib/links.mjs';
import { linkRoles, isInside } from '../commands/lib/enginefile.mjs';
import { tmp } from './helpers.mjs';

function fixture() {
  const root = tmp();
  const app = path.join(root, 'app');
  const dir = path.join(app, 'modules', 'crew');
  const w = (rel, text = 'x') => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  w('agents/designer.md'); w('agents/reviewer.md'); w('agents/notes.txt'); w('agents/.hidden.md');
  w('skills/planning/SKILL.md'); w('skills/review/SKILL.md'); w('rules/house.md');
  const mod = { id: 'crew', dir, claude: { agents: ['agents/*.md'], skills: ['skills/*'], rules: ['rules/*.md'] }, roles: ['agents/designer.md'] };
  const claude = path.join(root, 'user-home', '.claude');
  const p = paths(path.join(root, 'home'));
  return { root, app, dir, mod, claude, p };
}

test('expandGlob: star inside one path part, sorted, no dot files', () => {
  const f = fixture();
  assert.deepEqual(expandGlob(f.dir, 'agents/*.md').map((x) => path.basename(x)), ['designer.md', 'reviewer.md']);
  assert.deepEqual(expandGlob(f.dir, 'skills/*').map((x) => path.basename(x)), ['planning', 'review']);
  assert.deepEqual(expandGlob(f.dir, 'rules/house.md').length, 1);
  assert.deepEqual(expandGlob(f.dir, 'nope/*.md'), []);
});

test('applyLinks creates links, records them, and is idempotent', () => {
  const f = fixture();
  assert.equal(wantedLinks([f.mod], f.claude).length, 5);
  const first = applyLinks(f.p, [f.mod], f.app, { root: f.claude });
  assert.equal(first.created.length, 5);
  assert.equal(fs.readlinkSync(path.join(f.claude, 'agents', 'designer.md')), path.join(f.dir, 'agents', 'designer.md'));
  assert.ok(fs.lstatSync(path.join(f.claude, 'skills', 'planning')).isSymbolicLink());
  const rec = JSON.parse(fs.readFileSync(linksFile(f.p), 'utf8'));
  assert.equal(rec.links.length, 5);
  assert.deepEqual(Object.keys(rec.links[0]).sort(), ['kind', 'link', 'module', 'target']);
  const second = applyLinks(f.p, [f.mod], f.app, { root: f.claude });
  assert.equal(second.created.length, 0);
  assert.equal(second.kept.length, 5);
});

test('applyLinks never replaces a real file, a real folder or a link to somewhere else', () => {
  const f = fixture();
  fs.mkdirSync(path.join(f.claude, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(f.claude, 'skills', 'planning'), { recursive: true });
  fs.writeFileSync(path.join(f.claude, 'skills', 'planning', 'SKILL.md'), 'mine');
  fs.writeFileSync(path.join(f.claude, 'agents', 'designer.md'), 'my own designer');
  const foreign = path.join(f.root, 'elsewhere.md');
  fs.writeFileSync(foreign, 'foreign');
  fs.symlinkSync(foreign, path.join(f.claude, 'agents', 'reviewer.md'));

  const res = applyLinks(f.p, [f.mod], f.app, { root: f.claude });
  assert.equal(fs.readFileSync(path.join(f.claude, 'agents', 'designer.md'), 'utf8'), 'my own designer');
  assert.ok(!fs.lstatSync(path.join(f.claude, 'agents', 'designer.md')).isSymbolicLink());
  assert.equal(fs.readlinkSync(path.join(f.claude, 'agents', 'reviewer.md')), foreign);
  assert.equal(fs.readFileSync(path.join(f.claude, 'skills', 'planning', 'SKILL.md'), 'utf8'), 'mine');
  assert.equal(res.skipped.length, 3);
  assert.equal(res.created.length, 2);
  const rec = JSON.parse(fs.readFileSync(linksFile(f.p), 'utf8')).links.map((l) => path.basename(l.link)).sort();
  assert.deepEqual(rec, ['house.md', 'review'], 'only links we made are recorded');

  // uninstall leaves the user's things alone too
  const rm = removeLinks(f.p);
  assert.equal(rm.removed.length, 2);
  assert.equal(fs.readFileSync(path.join(f.claude, 'agents', 'designer.md'), 'utf8'), 'my own designer');
  assert.equal(fs.readlinkSync(path.join(f.claude, 'agents', 'reviewer.md')), foreign);
});

test('applyLinks repoints a stale link of ours and removes links of a module that was turned off', () => {
  const f = fixture();
  fs.mkdirSync(path.join(f.claude, 'rules'), { recursive: true });
  const oldTarget = path.join(f.app, 'modules', 'old', 'rules', 'house.md');
  fs.symlinkSync(oldTarget, path.join(f.claude, 'rules', 'house.md')); // dangling, but inside our app
  const res = applyLinks(f.p, [f.mod], f.app, { root: f.claude });
  assert.equal(res.created.length, 5);
  // rules are managed COPIES (a symlink outside ~/.claude makes Claude stop at an import prompt)
  const rule = path.join(f.claude, 'rules', 'house.md');
  assert.ok(fs.lstatSync(rule).isFile(), 'our old symlink was replaced by a real file');
  assert.equal(fs.readFileSync(rule, 'utf8'), markedRule(fs.readFileSync(path.join(f.dir, 'rules', 'house.md'), 'utf8')));
  assert.ok(fs.readFileSync(rule, 'utf8').includes(RULE_MARKER));
  // a second run keeps it; a user's own file of the same name is never replaced
  assert.ok(applyLinks(f.p, [f.mod], f.app, { root: f.claude }).kept.includes(rule));

  const off = applyLinks(f.p, [], f.app, { root: f.claude });
  assert.equal(off.removed.length, 5);
  assert.deepEqual(fs.readdirSync(path.join(f.claude, 'agents')), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(linksFile(f.p), 'utf8')).links, []);
});

test('removeLinks leaves a link that the user repointed', () => {
  const f = fixture();
  applyLinks(f.p, [f.mod], f.app, { root: f.claude });
  const link = path.join(f.claude, 'rules', 'house.md');
  const other = path.join(f.root, 'other.md');
  fs.writeFileSync(other, 'o');
  fs.unlinkSync(link);
  fs.symlinkSync(other, link);
  const rm = removeLinks(f.p);
  assert.equal(rm.removed.length, 4);
  assert.deepEqual(rm.left, [link]);
  assert.equal(fs.readlinkSync(link), other);
});

test('linkRoles links role files into the engine runtime and never replaces a real file', () => {
  const f = fixture();
  const agents = path.join(f.p.engineHome, 'runtime', '1.2.3', 'plugin', 'agents');
  assert.deepEqual(linkRoles(f.p, [f.mod], f.app), { linked: [], kept: [], skipped: [] }, 'no runtime yet → nothing to do');
  fs.mkdirSync(agents, { recursive: true });
  const first = linkRoles(f.p, [f.mod], f.app);
  assert.deepEqual(first.linked, [path.join(agents, 'designer.md')]);
  assert.equal(fs.readlinkSync(path.join(agents, 'designer.md')), path.join(f.dir, 'agents', 'designer.md'));
  assert.equal(linkRoles(f.p, [f.mod], f.app).kept.length, 1);
  fs.unlinkSync(path.join(agents, 'designer.md'));
  fs.writeFileSync(path.join(agents, 'designer.md'), 'built-in role');
  const third = linkRoles(f.p, [f.mod], f.app);
  assert.equal(third.skipped.length, 1);
  assert.equal(fs.readFileSync(path.join(agents, 'designer.md'), 'utf8'), 'built-in role');
});

test('isInside', () => {
  assert.equal(isInside('/a/b/c', '/a/b'), true);
  assert.equal(isInside('/a/b', '/a/b'), false);
  assert.equal(isInside('/a/bc', '/a/b'), false);
  assert.equal(isInside('/x', '/a/b'), false);
});
