// Playbook: rendering, idempotent install/uninstall on a temp HOME, no personal data in the output.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-playbook-'));
const REAL_HOME = os.homedir();
process.env.HOME = path.join(TMP, 'home');
process.env.MC_HOME = path.join(TMP, 'home', '.0to1');
process.env.MC_NONINTERACTIVE = '1';
fs.mkdirSync(process.env.HOME, { recursive: true });

const { render, tildify } = await import('../lib/render.mjs');
const inst = await import('../lib/install.mjs');
const { setup } = await import('../setup.mjs');
const { doctor } = await import('../doctor.mjs');
const { makeCtx } = await import('../../../cli/lib/ctx.mjs');

function ctxWith(cfg = {}) {
  const ctx = makeCtx({ home: process.env.MC_HOME });
  for (const [k, v] of Object.entries(cfg)) ctx.set(k, v);
  ctx.log = { info() {}, ok() {}, warn() {}, err() {}, step() {}, dim() {} };
  return ctx;
}
const read = (f) => fs.readFileSync(f, 'utf8');

before(() => assert.notEqual(os.homedir(), REAL_HOME, 'tests must not run against the real HOME'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('render: replaces dotted keys, warns on unknown keys', () => {
  const r = render('Hi {{owner.name}} on {{ laptop.host }}. {{nope.key}}!', { owner: { name: 'Ada' }, laptop: { host: 'lap' } });
  assert.equal(r.text, 'Hi Ada on lap. !');
  assert.deepEqual(r.warnings, ['nope.key']);
});

test('render: if / else branches', () => {
  const t = 'A{{#if laptop.host}}yes {{laptop.host}}{{else}}no{{/if}}B{{#if x}}hidden{{/if}}';
  assert.equal(render(t, { laptop: { host: 'h' } }).text, 'Ayes hB');
  assert.equal(render(t, { laptop: { host: '' } }).text, 'AnoB');
  assert.deepEqual(render(t, { laptop: { host: '' } }).warnings, []);
});

test('tildify keeps the user name out of rendered paths', () => {
  assert.equal(tildify(path.join(os.homedir(), '.0to1', 'playbook')), '~/.0to1/playbook');
  assert.equal(tildify('/opt/x'), '/opt/x');
});

test('renderPlaybook: writes every template, no unknown keys, no placeholders left', () => {
  const ctx = ctxWith({ 'owner.name': 'Ada Example', 'owner.timezone': 'UTC', 'laptop.host': 'my-laptop', 'laptop.user': 'ada' });
  const r = inst.renderPlaybook(ctx);
  assert.deepEqual(r.warnings, []);
  const loc = inst.locations(ctx);
  const files = ['CLAUDE.md', ...inst.ruleNames().map((n) => `rules/${n}`)];
  assert.deepEqual(inst.ruleNames(), ['design-routing.md', 'house-rules.md', 'laptop-access.md', 'skill-routing.md']);
  for (const f of files) {
    const text = read(path.join(loc.out, f));
    assert.ok(!/\{\{|\}\}/.test(text), `${f} still has a placeholder`);
  }
  assert.match(read(loc.harness), /You work for Ada Example\./);
  const laptop = read(path.join(loc.rulesOut, 'laptop-access.md'));
  assert.match(laptop, /ada@my-laptop/);
  assert.match(laptop, /~\/Desktop\/0to1/);
  assert.ok(!/No laptop is configured/.test(laptop));
  assert.match(read(path.join(loc.rulesOut, 'design-routing.md')), /^---\ndescription:/, 'frontmatter must stay first');
});

test('renderPlaybook: the no-laptop branch', () => {
  const ctx = ctxWith({ 'laptop.host': '', 'laptop.user': '', 'owner.name': '' });
  inst.renderPlaybook(ctx);
  const loc = inst.locations(ctx);
  const laptop = read(path.join(loc.rulesOut, 'laptop-access.md'));
  assert.match(laptop, /No laptop is configured/);
  assert.ok(!/ssh -o BatchMode/.test(laptop));
  assert.match(read(loc.harness), /You work for the owner of this machine\./);
});

test('renderPlaybook: a file the user edited is kept; the new version goes to .new', () => {
  const ctx = ctxWith();
  inst.renderPlaybook(ctx);
  const f = path.join(inst.locations(ctx).rulesOut, 'house-rules.md');
  fs.appendFileSync(f, '\nMy own rule.\n');
  ctx.set('owner.name', 'Someone');             // config change does not touch house-rules, so force a diff:
  const mine = read(f);
  const r = inst.renderPlaybook(ctx);
  assert.deepEqual(r.kept, ['rules/house-rules.md']);
  assert.equal(read(f), mine);
  assert.ok(fs.existsSync(`${f}.new`));
  fs.rmSync(f); fs.rmSync(`${f}.new`);
  assert.deepEqual(inst.renderPlaybook(ctx).kept, []);
});

test('block: insert is idempotent and removal restores the file exactly', () => {
  const ctx = ctxWith();
  const { claudeMd } = inst.locations(ctx);
  const original = '# My own rules\n\n- keep this line\n';
  fs.mkdirSync(path.dirname(claudeMd), { recursive: true });
  fs.writeFileSync(claudeMd, original);
  assert.equal(inst.installBlock(ctx), 'added');
  const once = read(claudeMd);
  assert.ok(once.startsWith(original));
  assert.match(once, /@~\/\.0to1\/playbook\/CLAUDE\.md/);
  assert.equal(inst.installBlock(ctx), 'unchanged');
  assert.equal(read(claudeMd), once);
  assert.equal(once.split(inst.BLOCK_START).length - 1, 1, 'exactly one block');
  // text the user adds after the block survives an uninstall
  fs.appendFileSync(claudeMd, '\n## Later notes\n');
  assert.equal(inst.removeBlock(ctx), true);
  assert.equal(read(claudeMd), original + '\n## Later notes\n');
  assert.equal(inst.removeBlock(ctx), false);
  fs.writeFileSync(claudeMd, original);
  inst.installBlock(ctx); inst.removeBlock(ctx);
  assert.equal(read(claudeMd), original);
});

test('block: a stale block is updated in place, not duplicated', () => {
  const ctx = ctxWith();
  const { claudeMd } = inst.locations(ctx);
  fs.writeFileSync(claudeMd, `top\n\n${inst.BLOCK_START}\n@/old/place/CLAUDE.md\n${inst.BLOCK_END}\n\nbottom\n`);
  assert.equal(inst.installBlock(ctx), 'updated');
  const text = read(claudeMd);
  assert.ok(!text.includes('/old/place'));
  assert.ok(text.startsWith('top\n\n') && text.endsWith('\n\nbottom\n'));
  assert.equal(text.split('0to1:playbook:start').length - 1, 1);
  fs.rmSync(claudeMd);
});

test('block: a CLAUDE.md that we created is removed again on uninstall', () => {
  const ctx = ctxWith();
  const { claudeMd } = inst.locations(ctx);
  assert.ok(!fs.existsSync(claudeMd));
  inst.installBlock(ctx);
  assert.ok(fs.existsSync(claudeMd));
  inst.removeBlock(ctx);
  assert.ok(!fs.existsSync(claudeMd));
});

test('rule files: real files with our marker; idempotent; foreign files never replaced; uninstall removes only ours', () => {
  const ctx = ctxWith();
  inst.renderPlaybook(ctx);
  const { claudeRules } = inst.locations(ctx);
  fs.mkdirSync(claudeRules, { recursive: true });
  const userRule = path.join(claudeRules, 'my-rule.md');
  const foreign = path.join(claudeRules, '0to1-house-rules.md');
  const elsewhere = path.join(claudeRules, '0to1-elsewhere.md');
  fs.writeFileSync(userRule, 'mine');
  fs.writeFileSync(foreign, 'a real file with our prefix');
  fs.symlinkSync(userRule, elsewhere);
  const r1 = inst.installRules(ctx);
  assert.deepEqual(r1.skipped, [foreign]);
  assert.equal(read(foreign), 'a real file with our prefix');
  const pb = path.join(claudeRules, '0to1-playbook.md');
  assert.ok(fs.lstatSync(pb).isFile(), 'a real file, never a symlink (symlinks outside ~/.claude trigger an import prompt)');
  assert.ok(read(pb).includes(inst.MARKER));
  // front matter stays first so Claude still reads `paths:`
  const dr = read(path.join(claudeRules, '0to1-design-routing.md'));
  if (dr.startsWith('---')) assert.ok(dr.indexOf(inst.MARKER) > dr.indexOf('\n---\n', 3));
  const r2 = inst.installRules(ctx);
  assert.equal(r2.written.length, 0);
  assert.equal(r2.unchanged.length, r1.written.length);
  // a re-render with new content refreshes our files
  fs.appendFileSync(path.join(inst.locations(ctx).rulesOut, 'skill-routing.md'), '\nextra\n');
  assert.equal(inst.fileState(ctx, inst.ruleFiles(ctx).find((f) => f.name === 'skill-routing.md')), 'stale');
  assert.equal(inst.installRules(ctx).written.length, 1);
  const removed = inst.removeRules(ctx);
  assert.equal(removed.length, r1.written.length);
  assert.deepEqual(fs.readdirSync(claudeRules).sort(), ['0to1-elsewhere.md', '0to1-house-rules.md', 'my-rule.md']);
  for (const f of [userRule, foreign, elsewhere]) fs.rmSync(f);
});

test('migration: an older install (@import block + symlinks) becomes rule files; the user text stays', () => {
  const ctx = ctxWith();
  inst.renderPlaybook(ctx);
  const loc = inst.locations(ctx);
  fs.mkdirSync(loc.claudeRules, { recursive: true });
  fs.writeFileSync(loc.claudeMd, '# Mine\n');
  inst.installBlock(ctx);                                        // what the old version did
  const legacy = path.join(loc.claudeRules, '0to1-house-rules.md');
  fs.symlinkSync(path.join(loc.rulesOut, 'house-rules.md'), legacy);
  assert.equal(inst.isConnected(ctx), false);
  const r = inst.installRules(ctx);
  assert.ok(r.migrated.includes('CLAUDE.md @import block'));
  assert.ok(r.migrated.includes(legacy));
  assert.equal(read(loc.claudeMd), '# Mine\n', 'only our block is removed');
  assert.ok(fs.lstatSync(legacy).isFile());
  assert.equal(inst.isConnected(ctx), true);
  inst.uninstall(ctx);
  fs.rmSync(loc.claudeMd); // tests share one HOME: leave it as we found it
});

test('no external includes: nothing we install in ~/.claude/rules resolves outside ~/.claude', () => {
  const ctx = ctxWith();
  inst.renderPlaybook(ctx);
  inst.installRules(ctx);
  const { claudeRules } = inst.locations(ctx);
  for (const f of fs.readdirSync(claudeRules)) {
    const full = path.join(claudeRules, f);
    assert.ok(!fs.lstatSync(full).isSymbolicLink(), `${f} must not be a symlink`);
    assert.doesNotMatch(read(full), /^@/m, `${f} must not import other files`);
  }
  inst.uninstall(ctx);
});

test('setup + doctor: connect, check, run twice, uninstall', async () => {
  const ctx = ctxWith({ 'owner.name': 'Ada Example' });
  const bad = await doctor(ctx);
  assert.ok(bad.some((c) => !c.ok));
  await setup(ctx);
  const loc = inst.locations(ctx);
  const snapshot = fs.readdirSync(loc.claudeRules).sort().map((f) => read(path.join(loc.claudeRules, f))).join('|');
  await setup(ctx);
  assert.equal(fs.readdirSync(loc.claudeRules).sort().map((f) => read(path.join(loc.claudeRules, f))).join('|'), snapshot);
  assert.ok(!fs.existsSync(loc.claudeMd), 'setup never touches ~/.claude/CLAUDE.md');
  const good = await doctor(ctx);
  assert.deepEqual(good.filter((c) => !c.ok), []);
  assert.equal(good.length, 1 + inst.ruleFiles(ctx).length);
  const r = inst.uninstall(ctx);
  assert.equal(r.block, false);
  assert.equal(r.rules.length, inst.ruleFiles(ctx).length);
  assert.ok(fs.existsSync(loc.harness), 'rendered files stay after uninstall');
});

test('setup: saying no leaves ~/.claude untouched', async () => {
  const ctx = ctxWith();
  ctx.confirm = async () => false;
  await setup(ctx);
  const loc = inst.locations(ctx);
  assert.ok(!fs.existsSync(loc.claudeMd));
  assert.deepEqual(fs.existsSync(loc.claudeRules) ? fs.readdirSync(loc.claudeRules) : [], []);
});

test('no personal data: templates and rendered output', () => {
  const ctx = ctxWith();
  inst.renderPlaybook(ctx);
  const loc = inst.locations(ctx);
  const files = [];
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? walk(p) : files.push(p); } };
  walk(inst.TEMPLATES); walk(loc.out);
  const user = path.basename(REAL_HOME);
  const banned = [
    /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/,     // Tailscale-style address
    /\/(home|Users)\/[a-z][\w.-]*\//,                                    // a real home folder
    new RegExp(['mac', 'book|mac', '-mini'].join(''), 'i'),                                                // device host names
    new RegExp(['octo', 'mux'].join(''), 'i'),                          // the engine's upstream name
    /\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/,                                   // bot token shape
  ];
  if (user.length > 2) banned.push(new RegExp(`\\b${user}\\b`));
  assert.ok(files.length >= 10);
  for (const f of files) {
    const text = read(f);
    for (const re of banned) assert.ok(!re.test(text), `${f} matches ${re}`);
  }
});
