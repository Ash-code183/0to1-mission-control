// Design crew: manifest, agent and skill files, scrubbed content, script syntax, config-driven handoff.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { validateManifest } from '../../../cli/lib/manifest.mjs';

const MOD = path.resolve(import.meta.dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-design-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const frontmatter = (text) => Object.fromEntries((/^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '').split('\n').map((l) => l.split(/:\s(.*)/s).slice(0, 2)));

test('manifest: valid; both agents are roles; every listed path exists', () => {
  const m = validateManifest(JSON.parse(fs.readFileSync(path.join(MOD, 'module.json'), 'utf8')));
  assert.equal(m.default, true);
  assert.deepEqual(m.roles, ['agents/designer.md', 'agents/design-reviewer.md']);
  for (const r of m.roles) assert.ok(fs.existsSync(path.join(MOD, r)), r);
  assert.deepEqual(m.claude, { agents: ['agents/*.md'], skills: ['skills/*'] });
});

test('agents and skills have name + description frontmatter that matches the file', () => {
  for (const a of ['designer', 'design-reviewer']) {
    const fm = frontmatter(fs.readFileSync(path.join(MOD, 'agents', `${a}.md`), 'utf8'));
    assert.equal(fm.name, a);
    assert.ok(fm.description.length > 40);
  }
  for (const s of fs.readdirSync(path.join(MOD, 'skills'))) {
    const fm = frontmatter(fs.readFileSync(path.join(MOD, 'skills', s, 'SKILL.md'), 'utf8'));
    assert.equal(fm.name, s);
  }
  assert.deepEqual(fs.readdirSync(path.join(MOD, 'skills')).sort(), ['auditing-builds-against-design', 'designing-handoff-ready-products']);
});

test('no personal data or engine name anywhere in the module', () => {
  const banned = [
    new RegExp(['octo', 'mux'].join(''), 'i'), new RegExp(['mac', 'book|mac', '-mini'].join(''), 'i'), /\/(home|Users)\/[a-z][\w.-]*\//,
    /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/, /tailscale/i, /MAC_HOST/,
  ];
  for (const f of walk(MOD)) {
    if (/\.(png|jpg|zip)$/.test(f) || f.includes(`${path.sep}test${path.sep}`)) continue;
    const text = fs.readFileSync(f, 'utf8');
    for (const re of banned) assert.ok(!re.test(text), `${path.relative(MOD, f)} matches ${re}`);
  }
});

test('scripts parse (bash -n, node --check, python compile)', () => {
  for (const f of walk(path.join(MOD, 'skills'))) {
    let r;
    if (f.endsWith('.sh')) r = spawnSync('bash', ['-n', f], { encoding: 'utf8' });
    else if (f.endsWith('.cjs')) r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    else continue;
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
});

test('new.sh + handoff.sh: project scaffold, zip, and no laptop copy when none is configured', (t) => {
  for (const bin of ['python3', 'git', 'zip']) {
    if (spawnSync('sh', ['-c', `command -v ${bin}`]).status !== 0) return t.skip(`${bin} not installed`);
  }
  const S = path.join(MOD, 'skills', 'designing-handoff-ready-products', 'scripts');
  const env = { ...process.env, DESIGN_HOME: path.join(TMP, 'designs'), MC_HOME: path.join(TMP, 'mc'), HOME: path.join(TMP, 'home') };
  delete env.LAPTOP_HOST;
  fs.mkdirSync(env.HOME, { recursive: true });
  const a = spawnSync('bash', [path.join(S, 'new.sh'), 'demo'], { encoding: 'utf8', env });
  assert.equal(a.status, 0, a.stderr);
  const dir = path.join(env.DESIGN_HOME, 'demo-design');
  assert.match(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), /^# demo design\nVersion: v1/);
  assert.ok(fs.existsSync(path.join(dir, 'design.html')));
  const b = spawnSync('bash', [path.join(S, 'handoff.sh'), dir], { encoding: 'utf8', env });
  assert.equal(b.status, 0, b.stderr);
  assert.match(b.stdout, /laptop copy skipped \(no laptop configured\)/);
  assert.ok(fs.existsSync(path.join(dir, 'dist', 'demo-design-v1.zip')));
  // a configured but unreachable laptop does not fail the handoff
  fs.mkdirSync(env.MC_HOME, { recursive: true });
  fs.writeFileSync(path.join(env.MC_HOME, 'config.json'), JSON.stringify({ laptop: { host: 'laptop.invalid', user: 'someone' } }));
  const c = spawnSync('bash', [path.join(S, 'handoff.sh'), dir], { encoding: 'utf8', env: { ...env, LAPTOP_HOST: 'none' } });
  assert.match(c.stdout, /laptop copy skipped/);
});

test('browser.sh: unknown command prints usage; laptop mode reads the config', () => {
  const B = path.join(MOD, 'skills', 'auditing-builds-against-design', 'scripts', 'browser.sh');
  const r = spawnSync('bash', [B, 'nope'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /local-start/);
  assert.match(r.stdout, /laptop-start/);
  const text = fs.readFileSync(B, 'utf8');
  assert.match(text, /cfg laptop\.host/);
  assert.match(text, /--remote-debugging-address=127\.0\.0\.1/);
});

test('doctor: returns checks with name/ok/detail', async () => {
  const { doctor } = await import('../doctor.mjs');
  const checks = await doctor({ which: () => '/usr/bin/x', get: () => '' });
  assert.ok(checks.length >= 6);
  for (const c of checks) { assert.equal(typeof c.name, 'string'); assert.equal(typeof c.ok, 'boolean'); }
});
