// Video crew module: manifest, clone/update logic with a stubbed git, the vk wrapper. No network.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-video-'));
process.env.MC_HOME = path.join(TMP, 'mc');
process.env.MC_NONINTERACTIVE = '1';
delete process.env.MC_VIDEO_INSTALL;

const { makeCtx } = await import('../../../cli/lib/ctx.mjs');
const { validateManifest } = await import('../../../cli/lib/manifest.mjs');
const crew = await import('../lib/crew.mjs');
const { setup } = await import('../setup.mjs');
const { doctor } = await import('../doctor.mjs');
const MOD = path.resolve(import.meta.dirname, '..');

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

/** ctx whose `git clone` creates a fake crew repo instead of using the network. */
function fakeCtx(calls = []) {
  const ctx = makeCtx({ home: process.env.MC_HOME });
  ctx.log = { info() {}, ok() {}, warn() {}, err() {}, step() {}, dim() {} };
  ctx.which = (b) => `/usr/bin/${b}`;
  const realSh = ctx.sh;
  ctx.sh = (cmd, args = [], opts = {}) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git' && args[0] === 'clone') {
      const dir = args.at(-1);
      const scripts = path.join(dir, 'skills', 'producing-brand-videos', 'scripts');
      fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'agents'), { recursive: true });
      fs.mkdirSync(scripts, { recursive: true });
      for (const a of ['video-producer', 'video-editor']) fs.writeFileSync(path.join(dir, 'agents', `${a}.md`), `---\nname: ${a}\n---\n`);
      fs.writeFileSync(path.join(dir, 'install.sh'), '#!/bin/sh\nexit 0\n');
      fs.writeFileSync(path.join(scripts, 'vk'), '#!/bin/sh\nif [ "$1" = doctor ]; then echo "all good"; exit 0; fi\necho "venice=${VENICE_API_KEY:-none} pexels=${PEXELS_API_KEY:-none} other=${OTHER_KEY:-none} args=$*"\n', { mode: 0o755 });
      return { code: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'git') return { code: 0, stdout: 'Already up to date.', stderr: '' };
    if (cmd === 'bash') return { code: 0, stdout: '', stderr: '' };
    return realSh(cmd, args, opts);
  };
  return ctx;
}

test('manifest: valid, off by default, declares the keys and the role files', () => {
  const m = validateManifest(JSON.parse(fs.readFileSync(path.join(MOD, 'module.json'), 'utf8')));
  assert.equal(m.id, 'crews-video');
  assert.equal(m.default, false);
  const secrets = Object.fromEntries(m.requires.secrets.map((s) => [s.name, s]));
  assert.deepEqual(Object.keys(secrets).sort(), [...crew.KEY_NAMES].sort());
  assert.equal(secrets.VENICE_API_KEY.scope, 'models');
  assert.equal(secrets.VENICE_API_KEY.required, true);
  for (const n of ['PEXELS_API_KEY', 'PIXABAY_API_KEY', 'GETXAPI_KEY']) {
    assert.equal(secrets[n].scope, 'tools');
    assert.equal(secrets[n].required, false);
  }
  assert.deepEqual(m.homeRoles, ['crews/video/agents/*.md']);
  assert.ok(!fs.existsSync(path.join(MOD, 'agents')), 'the crew is not vendored');
});

test('doctor before setup: one failing check, no crash', async () => {
  const checks = await doctor(fakeCtx());
  assert.equal(checks.length, 1);
  assert.equal(checks[0].ok, false);
});

test('setup: clones into <home>/crews/video, writes the wrapper, does not run the installer unasked', async () => {
  const calls = [];
  const ctx = fakeCtx(calls);
  await setup(ctx);
  const cp = crew.crewPaths(ctx);
  assert.equal(cp.dir, path.join(process.env.MC_HOME, 'crews', 'video'));
  assert.deepEqual(calls[0], ['git', 'clone', '--depth', '1', crew.REPO_URL, cp.dir]);
  assert.deepEqual(crew.listAgents(ctx), ['video-editor.md', 'video-producer.md']);
  assert.ok(fs.statSync(cp.wrapper).mode & 0o100, 'wrapper is executable');
  assert.ok(!calls.some((c) => c[0] === 'bash'), 'installer needs consent');
});

test('setup again: updates the clone (fast-forward only); installer runs with MC_VIDEO_INSTALL=1', async () => {
  const calls = [];
  const ctx = fakeCtx(calls);
  process.env.MC_VIDEO_INSTALL = '1';
  await setup(ctx);
  delete process.env.MC_VIDEO_INSTALL;
  const cp = crew.crewPaths(ctx);
  assert.deepEqual(calls[0].slice(0, 5), ['git', '-C', cp.dir, 'pull', '--ff-only']);
  assert.deepEqual(calls.find((c) => c[0] === 'bash'), ['bash', cp.installer]);
});

test('setup: declined → nothing is downloaded', async () => {
  const calls = [];
  const ctx = fakeCtx(calls);
  ctx.confirm = async () => false;
  await setup(ctx);
  assert.deepEqual(calls, []);
});

test('fetchCrew: refuses a non-empty folder that is not a clone', () => {
  const home = path.join(TMP, 'other');
  const ctx = makeCtx({ home });
  fs.mkdirSync(path.join(home, 'crews', 'video'), { recursive: true });
  fs.writeFileSync(path.join(home, 'crews', 'video', 'notes.txt'), 'mine');
  const r = crew.fetchCrew(ctx);
  assert.equal(r.ok, false);
  assert.equal(r.action, 'blocked');
});

test('vk wrapper: passes only the media keys from the store', () => {
  const ctx = fakeCtx();
  ctx.secrets.set('models', 'VENICE_API_KEY', 'venice-test-value');
  ctx.secrets.set('tools', 'PEXELS_API_KEY', 'pexels-test-value');
  ctx.secrets.set('tools', 'OTHER_KEY', 'must-not-leak');
  const env = { ...process.env };
  for (const k of [...crew.KEY_NAMES, 'OTHER_KEY']) delete env[k];
  const r = spawnSync(crew.crewPaths(ctx).wrapper, ['hello', 'world'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'venice=venice-test-value pexels=pexels-test-value other=none args=hello world');
});

test('doctor after setup: runs vk doctor through the wrapper', async () => {
  const ctx = makeCtx({ home: process.env.MC_HOME });
  const checks = await doctor(ctx);
  assert.deepEqual(checks.map((c) => c.ok), [true, true, true, true], JSON.stringify(checks));
  assert.equal(checks.at(-1).name, 'video: vk doctor');
});
