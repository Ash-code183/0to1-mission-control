// Setup step "packs" (cli/commands/lib/svc-packs.mjs): the selection and the unattended mode.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox } from './helpers.mjs';
import { CATALOG, recommendedIds } from '../lib/catalog.mjs';
import { loadState } from '../lib/install.mjs';
import { runPacks, packsDone, parseSelection } from '../../../cli/commands/lib/svc-packs.mjs';
import { findService, envReady } from '../../../cli/commands/lib/services.mjs';

const sb = sandbox();
after(() => { delete process.env.MC_PACKS; sb.restore(); });
const { ctx } = sb;
const order = CATALOG.map((p) => p.id);
const rec = recommendedIds();
const withPacks = async (value, o = {}) => {
  if (value === undefined) delete process.env.MC_PACKS; else process.env.MC_PACKS = value;
  try { return await runPacks(ctx, o); } finally { delete process.env.MC_PACKS; }
};

test('selection: Enter = recommended, s = skip, none = nothing, numbers and ids mix, bad input is refused', () => {
  assert.deepEqual(parseSelection('', order, rec), rec);
  assert.equal(parseSelection('s', order, rec), null);
  assert.deepEqual(parseSelection('none', order, rec), []);
  assert.deepEqual(parseSelection('1, 3 gstack 1', order, rec), [order[0], order[2], 'gstack']);
  assert.deepEqual(parseSelection('recommended,layers', order, rec), [...rec, 'layers']);
  assert.throws(() => parseSelection('99', order, rec), /no number 99/);
  assert.throws(() => parseSelection('superpowers,gmgn-swap', order, rec), /unknown pack: gmgn-swap/);
  assert.deepEqual(order.slice(0, 3).sort(), [...rec].sort(), 'the recommended packs come first in the list');
});

test('the service is wired: connect packs, MC_PACKS', () => {
  const svc = findService('packs');
  assert.equal(svc.run, runPacks);
  assert.equal(svc.step, 'packs');
  assert.equal(envReady(svc), false);
});

test('unattended without MC_PACKS: skipped, nothing runs', async () => {
  const r = await withPacks(undefined, { inSetup: true });
  assert.equal(r.status, 'skipped');
  assert.match(r.detail, /MC_PACKS/);
  assert.equal(packsDone(ctx), false);
  assert.deepEqual(sb.claudeCalls(), []);
});

test('unattended with an unknown id: nothing is installed, even the known ids', async () => {
  const r = await withPacks('superpowers,not-a-pack', { inSetup: true });
  assert.equal(r.status, 'skipped');
  assert.match(r.detail, /unknown pack: not-a-pack.*Nothing was installed/);
  assert.equal((await withPacks('superpowers,not-a-pack')).status, 'pending');
  assert.deepEqual(sb.claudeCalls(), []);
  assert.equal(packsDone(ctx), false);
});

test('unattended MC_PACKS=id,id: installs exactly those', async () => {
  const r = await withPacks('code-review,commit-commands', { inSetup: true });
  assert.equal(r.status, 'done');
  assert.equal(r.detail, 'installed: code-review, commit-commands');
  assert.deepEqual(sb.claudeCalls().filter((a) => a[1] === 'install').map((a) => a[2]), ['code-review@claude-plugins-official', 'commit-commands@claude-plugins-official']);
  assert.deepEqual(Object.keys(loadState(ctx.paths).packs), ['code-review', 'commit-commands']);
  assert.equal(packsDone(ctx), true);
  assert.ok(ctx.get('modules.enabled').includes('packs'), 'the packs command is turned on');
  assert.deepEqual(sb.gitCalls(), []);
  assert.equal(fs.existsSync(path.join(sb.claude, 'skills')), false, 'plugins make no links');
  assert.equal((await withPacks(undefined)).status, 'done', 'a later run without MC_PACKS reports the installed packs');
});

test('unattended: "recommended" is the recommended set; a failed pack is named, the others still install', async () => {
  process.env.FAKE_CLAUDE_FAIL = 'install frontend-design';
  let r;
  try { r = await withPacks('recommended'); } finally { delete process.env.FAKE_CLAUDE_FAIL; }
  assert.equal(r.status, 'done');
  assert.equal(r.warn, true);
  assert.match(r.detail, /installed: superpowers, code-review; not installed: frontend-design/);
});

test('"none" marks the step done without installing; the module can be kept off by MC_MODULES', async () => {
  const other = sandbox();
  try {
    const run = async (v, o) => { process.env.MC_PACKS = v; try { return await runPacks(other.ctx, o); } finally { delete process.env.MC_PACKS; } };
    assert.equal((await run('gstack', { keepModules: true })).status, 'skipped');
    assert.deepEqual(other.gitCalls(), []);
    const r = await run('none');
    assert.deepEqual([r.status, r.detail], ['done', 'no packs (your choice)']);
    assert.equal(packsDone(other.ctx), true);
    assert.deepEqual(loadState(other.ctx.paths).packs, {});
    assert.deepEqual(other.claudeCalls(), []);
  } finally { other.restore(); }
});
