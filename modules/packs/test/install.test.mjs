import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox, skill } from './helpers.mjs';
import { byId } from '../lib/catalog.mjs';
import {
  pluginArgs, gitSteps, gitUrlProblem, gitRefProblem, idFromUrl, customPack, resolvePacks, wantedLinks,
  installPack, removePack, updatePack, loadState, packDir, stateFile, listPacks, setPrivate, privateSkillDirs,
} from '../lib/install.mjs';
import cmd from '../cli.mjs';

const sb = sandbox();
after(() => sb.restore());
const { ctx } = sb;
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const pack = (over = {}) => ({ id: 'demo', title: 'Demo', type: 'git', private: true, license: 'MIT', source: { url: 'https://example.test/o/demo.git', ref: 'v1', sha: SHA_A }, links: { skills: ['skills/*'], agents: ['agents/*.md'] }, ...over });
const isLink = (f) => { try { return fs.lstatSync(f).isSymbolicLink(); } catch { return false; } };

test('plugin packs: the exact claude arguments', () => {
  const a = pluginArgs(byId('superpowers'));
  assert.deepEqual(a.marketplaceAdd, ['plugin', 'marketplace', 'add', 'anthropics/claude-plugins-official']);
  assert.deepEqual(a.install, ['plugin', 'install', 'superpowers@claude-plugins-official', '--scope', 'user']);
  assert.deepEqual(a.uninstall, ['plugin', 'uninstall', 'superpowers@claude-plugins-official', '--scope', 'user']);
  assert.deepEqual(a.update, ['plugin', 'update', 'superpowers@claude-plugins-official', '--scope', 'user']);
  assert.deepEqual(pluginArgs(byId('agent-skills')).install.slice(0, 3), ['plugin', 'install', 'agent-skills@addy-agent-skills']);
});

test('git packs: a tag is a shallow clone of that tag; a commit is fetched alone; sparse packs download one folder', () => {
  const [clone] = gitSteps({ url: 'https://example.test/o/r.git', ref: 'v1.2.3' }, '/d');
  assert.deepEqual(clone.slice(4), ['clone', '-q', '--depth', '1', '--single-branch', '--branch', 'v1.2.3', '--', 'https://example.test/o/r.git', '/d']);
  assert.deepEqual(clone.slice(0, 2), ['-c', 'protocol.ext.allow=never']);
  const sha = gitSteps({ url: 'https://example.test/o/r.git', ref: SHA_A }, '/d').map((s) => s.slice(4));
  assert.deepEqual(sha, [['init', '-q', '/d'], ['-C', '/d', 'remote', 'add', 'origin', 'https://example.test/o/r.git'], ['-C', '/d', 'fetch', '-q', '--depth', '1', 'origin', SHA_A], ['-C', '/d', 'checkout', '-q', '--detach', 'FETCH_HEAD']]);
  const sparse = gitSteps(byId('impeccable').source, '/d').map((s) => s.slice(4));
  assert.ok(sparse[0].includes('--sparse') && sparse[0].includes('--filter=blob:none'));
  assert.deepEqual(sparse[1], ['-C', '/d', 'sparse-checkout', 'set', 'plugin']);
});

test('your own pack: only https or ssh URLs, a ref is required, option-like values are refused', () => {
  assert.equal(gitUrlProblem('https://github.com/acme/skills.git'), '');
  assert.equal(gitUrlProblem('git@github.com:acme/skills.git'), '');
  for (const bad of ['', '--upload-pack=touch x', 'ext::sh -c id', 'file:///etc', '/tmp/repo', 'http://plain.test/x', 'https://a.test/x y']) assert.notEqual(gitUrlProblem(bad), '', bad);
  assert.equal(gitRefProblem('v1.0.0'), '');
  for (const bad of ['', '-x', 'a..b', 'v1 --upload-pack']) assert.notEqual(gitRefProblem(bad), '', bad);
  assert.equal(idFromUrl('https://github.com/Acme/My_Skills.git'), 'my-skills');
  assert.throws(() => customPack({ url: 'https://github.com/acme/skills.git' }), /--ref/);
  assert.throws(() => customPack({ url: 'https://github.com/acme/gstack.git', ref: 'v1' }), /catalog pack/);
  const p = customPack({ url: 'https://github.com/acme/skills.git', ref: 'v2', id: 'acme' });
  assert.deepEqual([p.id, p.type, p.custom, p.source.ref], ['acme', 'git', true, 'v2']);
});

test('unknown id: refused before anything runs', async () => {
  assert.throws(() => resolvePacks(ctx.paths, ['superpowers', 'nope', 'gmgn-swap']), /unknown packs: nope, gmgn-swap/);
  sb.clearLogs();
  assert.equal(await cmd.run(['add', 'superpowers', 'nope'], ctx), 2);
  assert.deepEqual(sb.claudeCalls(), []);
  assert.deepEqual(sb.gitCalls(), []);
  assert.equal(fs.existsSync(stateFile(ctx.paths)), false);
});

test('plugin install: adds the marketplace once, installs, records; remove uninstalls only what we installed', async () => {
  sb.clearLogs();
  const r = await installPack(ctx, byId('superpowers'));
  assert.match(r.detail, /superpowers@claude-plugins-official/);
  assert.deepEqual(sb.claudeCalls(), [
    ['plugin', 'list', '--json'],
    ['plugin', 'marketplace', 'list', '--json'],
    ['plugin', 'marketplace', 'add', 'anthropics/claude-plugins-official'],
    ['plugin', 'install', 'superpowers@claude-plugins-official', '--scope', 'user'],
  ]);
  assert.equal(loadState(ctx.paths).packs.superpowers.preexisting, false);
  assert.deepEqual(ctx.get('packs.enabled'), ['superpowers']);

  // a plugin the user already had: nothing is installed, and remove leaves it alone
  fs.writeFileSync(path.join(sb.fake, 'plugins.json'), JSON.stringify([{ id: 'superpowers@claude-plugins-official' }, { id: 'code-review@claude-plugins-official' }]));
  sb.clearLogs();
  await installPack(ctx, byId('code-review'));
  assert.deepEqual(sb.claudeCalls(), [['plugin', 'list', '--json']]);
  assert.equal(loadState(ctx.paths).packs['code-review'].preexisting, true);
  sb.clearLogs();
  await removePack(ctx, 'code-review');
  assert.deepEqual(sb.claudeCalls(), [], 'no uninstall for a plugin that was there before');

  sb.clearLogs();
  await updatePack(ctx, 'superpowers');
  assert.deepEqual(sb.claudeCalls(), [['plugin', 'marketplace', 'update', 'claude-plugins-official'], ['plugin', 'update', 'superpowers@claude-plugins-official', '--scope', 'user']]);
  sb.clearLogs();
  await removePack(ctx, 'superpowers');
  assert.deepEqual(sb.claudeCalls(), [['plugin', 'uninstall', 'superpowers@claude-plugins-official', '--scope', 'user']]);
  assert.deepEqual(loadState(ctx.paths).packs, {});
  await assert.rejects(removePack(ctx, 'superpowers'), /not installed/);
});

test('plugin install fails → clear error, nothing recorded', async () => {
  fs.writeFileSync(path.join(sb.fake, 'plugins.json'), '[]');
  process.env.FAKE_CLAUDE_FAIL = 'plugin install';
  try { await assert.rejects(installPack(ctx, byId('frontend-design')), /Could not install the plugin frontend-design@claude-plugins-official: fake failure/); } finally { delete process.env.FAKE_CLAUDE_FAIL; }
  assert.equal(loadState(ctx.paths).packs['frontend-design'], undefined);
});

test('git install: clones at the tag, checks the commit, links skills and agents, records the links', async () => {
  sb.fixture({ 'skills/alpha/SKILL.md': skill('alpha'), 'skills/beta/SKILL.md': skill('beta'), 'skills/notes/readme.txt': 'not a skill', 'agents/helper.md': '# helper', 'agents/README.md': '# readme', 'LICENSE': 'MIT' }, SHA_A);
  sb.clearLogs();
  const r = await installPack(ctx, pack());
  const dir = packDir(ctx.paths, 'demo');
  assert.equal(dir, path.join(sb.home, 'packs', 'demo'));
  const calls = sb.gitCalls();
  assert.ok(calls[0].includes('clone') && calls[0].includes('--branch') && calls[0][calls[0].indexOf('--branch') + 1] === 'v1');
  assert.deepEqual(calls[0].slice(-3, -1), ['--', 'https://example.test/o/demo.git']);
  assert.ok(calls.at(-1).includes('rev-parse'));
  assert.equal(r.created.length, 3);
  for (const [kind, name, target] of [['skills', 'alpha', 'skills/alpha'], ['skills', 'beta', 'skills/beta'], ['agents', 'helper.md', 'agents/helper.md']]) {
    assert.equal(fs.readlinkSync(path.join(sb.claude, kind, name)), path.join(dir, target));
  }
  assert.equal(fs.existsSync(path.join(sb.claude, 'skills', 'notes')), false, 'a folder without SKILL.md is not a skill');
  assert.equal(fs.existsSync(path.join(sb.claude, 'agents', 'README.md')), false);
  const rec = loadState(ctx.paths).packs.demo;
  assert.equal(rec.sha, SHA_A);
  assert.equal(rec.links.length, 3);
  assert.ok(fs.existsSync(path.join(dir, 'LICENSE')), 'the licence file stays with the download');
  // again: no download, links kept
  sb.clearLogs();
  const again = await installPack(ctx, pack());
  assert.deepEqual(sb.gitCalls(), []);
  assert.equal(again.kept.length, 3);
});

test('git install: a moved tag (other commit than the pinned one) installs nothing', async () => {
  sb.fixture({ 'skills/evil/SKILL.md': skill('evil') }, SHA_B);
  await assert.rejects(installPack(ctx, pack({ id: 'moved' })), /not the version we checked.*Nothing was installed/s);
  assert.equal(fs.existsSync(packDir(ctx.paths, 'moved')), false);
  assert.equal(fs.existsSync(path.join(sb.claude, 'skills', 'evil')), false);
  assert.equal(loadState(ctx.paths).packs.moved, undefined);
  assert.deepEqual(fs.readdirSync(path.join(sb.home, 'packs')), ['demo'], 'no temp folder is left');
  process.env.FAKE_GIT_FAIL = 'clone';
  try { await assert.rejects(installPack(ctx, pack({ id: 'moved' })), /git clone failed: fatal: fake failure/); } finally { delete process.env.FAKE_GIT_FAIL; }
});

test('link safety: your files, your links and another pack\'s links are never replaced; links that leave the pack are ignored', async () => {
  const skills = path.join(sb.claude, 'skills');
  fs.mkdirSync(path.join(skills, 'mine'), { recursive: true });
  fs.writeFileSync(path.join(skills, 'mine', 'SKILL.md'), 'my own skill');
  const elsewhere = path.join(sb.root, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.symlinkSync(elsewhere, path.join(skills, 'linked'));
  fs.mkdirSync(path.join(sb.root, 'outside'));
  fs.writeFileSync(path.join(sb.root, 'outside', 'SKILL.md'), skill('escape'));
  sb.fixture({ 'skills/mine/SKILL.md': skill('mine'), 'skills/linked/SKILL.md': skill('linked'), 'skills/alpha/SKILL.md': skill('alpha'), 'skills/fresh/SKILL.md': skill('fresh') }, SHA_A);
  fs.symlinkSync(path.join(sb.root, 'outside'), path.join(sb.fake, 'fixture', 'skills', 'escape'));
  const r = await installPack(ctx, pack({ id: 'second' }));
  assert.deepEqual(r.created.map((l) => path.basename(l)), ['fresh']);
  assert.deepEqual(r.skipped.map((s) => [path.basename(s.link), s.reason.split(';')[0]]).sort(), [
    ['alpha', 'the pack "demo" already has this name'],
    ['linked', 'a link to something else is there'],
    ['mine', 'your own file or folder is there'],
  ]);
  assert.equal(fs.readFileSync(path.join(skills, 'mine', 'SKILL.md'), 'utf8'), 'my own skill');
  assert.equal(fs.readlinkSync(path.join(skills, 'linked')), elsewhere);
  assert.equal(fs.readlinkSync(path.join(skills, 'alpha')), path.join(packDir(ctx.paths, 'demo'), 'skills', 'alpha'));
  assert.equal(fs.existsSync(path.join(skills, 'escape')), false, 'a link inside the pack that points outside it is not linked');
  assert.deepEqual(wantedLinks(pack({ id: 'second' }), packDir(ctx.paths, 'second')).map((w) => path.basename(w.link)).sort(), ['alpha', 'fresh', 'linked', 'mine']);

  // remove: only the recorded links go; a link the user repointed stays
  const fresh = path.join(skills, 'fresh');
  fs.unlinkSync(fresh);
  fs.symlinkSync(elsewhere, fresh);
  const out = await removePack(ctx, 'second');
  assert.deepEqual(out.left, [fresh]);
  assert.equal(fs.readlinkSync(fresh), elsewhere);
  assert.equal(fs.existsSync(packDir(ctx.paths, 'second')), false);
  assert.ok(fs.existsSync(path.join(skills, 'mine', 'SKILL.md')) && isLink(path.join(skills, 'alpha')));
  fs.unlinkSync(fresh);
});

test('your own pack (--git): needs a clear yes; update --ref moves it and drops links that are gone; remove cleans up', async () => {
  sb.fixture({ 'SKILL.md': skill('root-skill'), 'skills/one/SKILL.md': skill('one'), 'skills/two/SKILL.md': skill('two') }, SHA_B);
  sb.clearLogs();
  assert.equal(await cmd.run(['add', '--git', 'https://example.test/acme/tools.git', '--ref', 'v1'], ctx), 2, 'no terminal and no --yes → refused');
  assert.deepEqual(sb.gitCalls(), []);
  assert.equal(await cmd.run(['add', '--git', '--upload-pack=x', '--ref', 'v1', '--yes'], ctx), 2);
  assert.equal(await cmd.run(['add', '--git', 'https://example.test/acme/tools.git', '--yes'], ctx), 2, '--ref is required');
  assert.deepEqual(sb.gitCalls(), []);
  assert.equal(await cmd.run(['add', '--git', 'https://example.test/acme/tools.git', '--ref', 'v1', '--yes'], ctx), 0);
  const rec = loadState(ctx.paths).packs.tools;
  assert.equal(rec.custom, true);
  assert.deepEqual(rec.links.map((l) => path.basename(l.link)).sort(), ['one', 'root-skill', 'two']);
  assert.equal(fs.readlinkSync(path.join(sb.claude, 'skills', 'root-skill')), packDir(ctx.paths, 'tools'));

  // a catalog pack keeps the version that Mission Control pinned
  sb.fixture({ 'skills/upstash-cli/SKILL.md': skill('upstash-cli') }, byId('upstash').source.sha);
  await installPack(ctx, byId('upstash'));
  await assert.rejects(updatePack(ctx, 'upstash', { ref: 'v9' }), /catalog pack/);
  sb.clearLogs();
  assert.match((await updatePack(ctx, 'upstash')).detail, /already at 1\.0\.0/);
  assert.deepEqual(sb.gitCalls(), [], 'same pinned commit: no download');
  await removePack(ctx, 'upstash');
  sb.fixture({ 'skills/one/SKILL.md': skill('one'), 'skills/three/SKILL.md': skill('three') }, SHA_A);
  sb.clearLogs();
  assert.equal(await cmd.run(['update', 'tools', '--ref', 'v2'], ctx), 0);
  assert.equal(sb.gitCalls()[0][sb.gitCalls()[0].indexOf('--branch') + 1], 'v2');
  const now = loadState(ctx.paths).packs.tools;
  assert.deepEqual([now.sha, now.source.ref], [SHA_A, 'v2']);
  assert.deepEqual(now.links.map((l) => path.basename(l.link)).sort(), ['one', 'three']);
  assert.equal(isLink(path.join(sb.claude, 'skills', 'two')), false, 'a skill that left the pack loses its link');
  assert.equal(isLink(path.join(sb.claude, 'skills', 'root-skill')), false);
  assert.ok(listPacks(ctx).some((r) => r.id === 'tools' && r.group === 'own' && r.installed));

  assert.equal(await cmd.run(['remove', 'tools'], ctx), 0);
  assert.equal(isLink(path.join(sb.claude, 'skills', 'one')), false);
  assert.equal(fs.existsSync(packDir(ctx.paths, 'tools')), false);
  assert.equal(loadState(ctx.paths).packs.tools, undefined);
});

test('private mode: off by default, opt-in per pack, only safe git packs', async () => {
  assert.deepEqual(privateSkillDirs(ctx), []);
  assert.throws(() => setPrivate(ctx, 'upstash', true), /not installed/);
  sb.fixture({ 'skills/gamma/SKILL.md': skill('gamma'), 'skills/hidden/SKILL.md': skill('hidden', 'private: false\n') }, SHA_A);
  await installPack(ctx, pack({ id: 'priv', links: { skills: ['skills/*'] } }));
  assert.deepEqual(privateSkillDirs(ctx), [], 'installed is not enough');
  assert.equal(await cmd.run(['private', 'priv', 'on'], ctx), 0);
  assert.deepEqual(ctx.get('private.packs'), ['priv']);
  assert.deepEqual(privateSkillDirs(ctx), [{ name: 'gamma', dir: path.join(packDir(ctx.paths, 'priv'), 'skills', 'gamma'), pack: 'priv' }], 'a skill that says "private: false" stays out');
  fs.writeFileSync(path.join(sb.fake, 'plugins.json'), '[]');
  await installPack(ctx, byId('superpowers'));
  assert.throws(() => setPrivate(ctx, 'superpowers', true), /plugin/);
  await removePack(ctx, 'priv');
  assert.deepEqual(ctx.get('private.packs'), [], 'remove also takes the pack out of private mode');
});

test('MCP pack: registers the optional server once, and removes only what it added', async () => {
  sb.clearLogs();
  const r = await installPack(ctx, byId('coingecko-mcp'));
  assert.match(r.detail, /coingecko/);
  assert.deepEqual(sb.claudeCalls(), [['mcp', 'add', '--scope', 'user', '--transport', 'http', 'coingecko', 'https://mcp.api.coingecko.com/mcp']]);
  sb.clearLogs();
  await removePack(ctx, 'coingecko-mcp');
  assert.deepEqual(sb.claudeCalls(), [['mcp', 'remove', '--scope', 'user', 'coingecko']]);
  fs.writeFileSync(path.join(sb.userHome, '.claude.json'), JSON.stringify({ mcpServers: { rea: { command: 'x' } } }));
  sb.clearLogs();
  await installPack(ctx, byId('rea-mcp'));
  assert.deepEqual(sb.claudeCalls(), [], 'a server the user already has is left alone');
  await removePack(ctx, 'rea-mcp');
  assert.deepEqual(sb.claudeCalls(), []);
});

test('packs list and info --json', async () => {
  const lines = [];
  const orig = console.log;
  console.log = (s) => lines.push(String(s));
  try {
    assert.equal(await cmd.run(['list', '--json'], ctx), 0);
    assert.equal(await cmd.run(['info', 'gstack', '--json'], ctx), 0);
  } finally { console.log = orig; }
  const list = JSON.parse(lines[0]);
  assert.ok(list.packs.find((p) => p.id === 'demo' || p.id === 'superpowers'));
  assert.equal(list.packs.find((p) => p.id === 'superpowers').installed, true);
  assert.equal(list.dropped[0].id, 'x-research');
  assert.equal(JSON.parse(lines[1]).source.ref, 'v1.109.0.0');
  assert.equal(await cmd.run(['info', 'nope'], ctx), 2);
});
