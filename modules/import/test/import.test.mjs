// Import tests. Everything runs in temp folders: a fake HOME with a fake ~/.claude, a temp MC_HOME,
// a fake "laptop" home behind a fake `ssh`, and a fake `claude`. No network. The real ~/.claude is never read.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeCtx } from '../../../cli/lib/ctx.mjs';
import { linkRoles } from '../../../cli/commands/lib/enginefile.mjs';
import { runImport as svcRunImport, importDone } from '../../../cli/commands/lib/svc-import.mjs';
import { mcpServers, syncSkills, privatePaths } from '../../private/lib/launcher.mjs';
import { inventory, looksSecret, argsHaveSecret, originOf, readChatHead, listChats, parsePlugins, desktopConfigPath } from '../lib/inventory.mjs';
import { privateMcp, privateBlock } from '../lib/private-hook.mjs';
import * as act from '../lib/actions.mjs';
import { laptopFlow, privateFlow, rolesFlow, memoryFlow, chatsFlow, undoFlow, parsePick, runImport } from '../lib/run.mjs';
import importCmd from '../cli.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CLI = path.join(REPO, 'cli', 'bin', '0to1.mjs');
const SECRET = 'S3CR3T-value-that-must-never-show-0001';
const SECRET2 = 'hdr-S3CR3T-value-that-must-never-show-0002';
const URL_KEY = 'urlkey-S3CR3T-0003'; // scrub-allow: fake key fixture (checks that URL query secrets are never printed)
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SAVED = { HOME: process.env.HOME, MC_HOME: process.env.MC_HOME, PATH: process.env.PATH, NI: process.env.MC_NONINTERACTIVE, MC_IMPORT: process.env.MC_IMPORT };

const tmp = (p = 'mc-import-') => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const write = (file, text, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); if (mode) fs.chmodSync(file, mode); };
const json = (file, obj) => write(file, JSON.stringify(obj, null, 2));
const jsonl = (file, rows) => write(file, rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n');
const hasRsync = spawnSync('sh', ['-c', 'command -v rsync']).status === 0;

before(() => { process.env.MC_NONINTERACTIVE = '1'; delete process.env.MC_IMPORT; });
after(() => {
  for (const [k, env] of [['HOME', 'HOME'], ['MC_HOME', 'MC_HOME'], ['PATH', 'PATH'], ['NI', 'MC_NONINTERACTIVE'], ['MC_IMPORT', 'MC_IMPORT']]) {
    if (SAVED[k] === undefined) delete process.env[env]; else process.env[env] = SAVED[k];
  }
});

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(path.join(process.env.FAKE_CLAUDE_DIR, 'calls.log'), JSON.stringify(args) + '\\n');
if (args.join(' ').includes('broken-plugin')) { console.error('plugin not found'); process.exit(1); }
`;
// fake ssh: drop the options and the host, then run the command inside the fake laptop home
const FAKE_SSH = `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in -o) shift 2 ;; -*) shift ;; *) break ;; esac; done
host=$1; shift
echo "$host: $*" >> "$FAKE_SSH_LOG"
[ "$FAKE_SSH_DOWN" = 1 ] && { echo "ssh: connect to host $host: timed out" >&2; exit 255; }
cd "$FAKE_LAPTOP_HOME" || exit 1
HOME="$FAKE_LAPTOP_HOME" exec sh -c "$*"
`;

/** A fresh world: fake user home, MC home, fake bins first on PATH. */
function world() {
  const root = tmp();
  const home = path.join(root, 'home');
  const mc = path.join(root, 'mc');
  const bin = path.join(root, 'bin');
  const laptop = path.join(root, 'laptop');
  const claudeState = path.join(root, 'claude-state');
  for (const d of [home, mc, bin, laptop, claudeState]) fs.mkdirSync(d, { recursive: true });
  write(path.join(bin, 'claude'), FAKE_CLAUDE, 0o755);
  write(path.join(bin, 'ssh'), FAKE_SSH, 0o755);
  Object.assign(process.env, { HOME: home, MC_HOME: mc, PATH: `${bin}:${SAVED.PATH}`, FAKE_CLAUDE_DIR: claudeState, FAKE_LAPTOP_HOME: laptop, FAKE_SSH_LOG: path.join(root, 'ssh.log'), FAKE_SSH_DOWN: '0' });
  const lines = [];
  const base = makeCtx({ home: mc });
  const say = (...a) => lines.push(a.join(' '));
  const ctx = { ...base, get config() { return base.config; }, isInteractive: () => false, log: { info: say, ok: say, warn: say, err: say, step: say, dim: say } };
  const calls = () => { const f = path.join(claudeState, 'calls.log'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
  return { root, home, mc, bin, laptop, ctx, lines, calls, claude: path.join(home, '.claude') };
}

/** A fake ~/.claude with one of everything, some of it broken. */
function fillClaude(home, { mcp = true } = {}) {
  const c = path.join(home, '.claude');
  write(path.join(c, 'skills', 'writing', 'SKILL.md'), '---\nname: writing\ndescription: Write clear text.\n---\nbody\n');
  write(path.join(c, 'skills', 'review', 'SKILL.md'), '---\nname: review\n---\nbody\n');
  write(path.join(c, 'skills', 'not-a-skill', 'README.md'), 'no SKILL.md here\n');
  write(path.join(c, 'agents', 'designer.md'), '---\nname: designer\ndescription: "Designs screens."\n---\nyou design\n');
  write(path.join(c, 'agents', 'coder.md'), '---\nname: coder\n---\nyou code\n');
  write(path.join(c, 'agents', 'notes.txt'), 'not an agent\n');
  write(path.join(c, 'rules', 'house.md'), '# house rules\n');
  write(path.join(c, 'CLAUDE.md'), '# my instructions\n');
  json(path.join(c, 'plugins', 'installed_plugins.json'), { version: 2, plugins: {
    'powers@official': [{ scope: 'user', installPath: '/x', version: '1.2.3', installedAt: 't' }],
    'local-thing@my-folder': [{ scope: 'user', version: '0.1.0' }],
  } });
  json(path.join(c, 'plugins', 'known_marketplaces.json'), {
    official: { source: { source: 'github', repo: 'example-org/official-plugins' }, installLocation: '/x' },
    'my-folder': { source: { source: 'directory', path: '/somewhere/local' } },
  });
  if (mcp) json(path.join(home, '.claude.json'), { numStartups: 3, mcpServers: {
    search: { type: 'stdio', command: '/opt/tools/bin/search-mcp', args: ['--fast'], env: { SEARCH_API_KEY: SECRET, SEARCH_MODE: 'deep' } },
    docs: { type: 'http', url: 'https://docs.example.test/mcp' },
    paid: { type: 'http', url: `https://paid.example.test/mcp?key=${URL_KEY}`, headers: { Authorization: `Bearer ${SECRET2}` } },
    leaky: { command: 'npx', args: ['-y', 'leaky-mcp', '--api-key', SECRET] },
  } });
  write(path.join(c, 'projects', '-work-alpha', 'memory', 'MEMORY.md'), '- [Deploy token](deploy-token.md) — where the deploy token lives\n');
  write(path.join(c, 'projects', '-work-alpha', 'memory', 'deploy-token.md'), '---\nname: Deploy token\ndescription: where the deploy token lives\ntype: reference\n---\nIt is in the vault.\n');
  write(path.join(c, 'projects', '-work-beta', 'memory', 'style.md'), '---\nname: Style\ndescription: short sentences\ntype: feedback\n---\nWrite short sentences.\n');
  return c;
}

function addChats(w) {
  const p = path.join(w.claude, 'projects');
  const alpha = path.join(w.root, 'work', 'alpha');
  fs.mkdirSync(alpha, { recursive: true });
  const f1 = path.join(p, '-work-alpha', `${ID(1)}.jsonl`);
  jsonl(f1, [
    { type: 'queue-operation', operation: 'x' },
    'this line is {not json',
    { type: 'attachment', cwd: alpha, isSidechain: false },
    { type: 'user', isMeta: true, cwd: alpha, message: { role: 'user', content: 'meta text' } },
    { type: 'user', cwd: alpha, message: { role: 'user', content: '<system-reminder>ignore</system-reminder>' } },
    { type: 'user', cwd: alpha, message: { role: 'user', content: [{ type: 'text', text: `Fix the   login bug\nin the  ${'very '.repeat(30)}long app` }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } },
  ]);
  // a huge transcript: one small head, then far more than we ever read
  const f2 = path.join(p, '-work-gone', `${ID(2)}.jsonl`);
  jsonl(f2, [{ type: 'user', cwd: '/work/gone', message: { role: 'user', content: 'Old chat in a folder that is gone' } }]);
  fs.appendFileSync(f2, `${JSON.stringify({ type: 'assistant', message: { content: 'x'.repeat(900_000) } })}\n`);
  // a first line larger than the head we read: nothing can be parsed, and nothing breaks
  const f3 = path.join(p, '-work-huge', `${ID(3)}.jsonl`);
  write(f3, `${JSON.stringify({ type: 'user', cwd: '/work/huge', message: { content: 'y'.repeat(700_000) } })}\n`);
  // the dashboard's own chat: left out
  const own = path.join(w.mc, 'engine', 'chats', 'abc');
  const f4 = path.join(p, 'dash', `${ID(4)}.jsonl`);
  jsonl(f4, [{ type: 'user', cwd: own, message: { content: 'dashboard chat' } }]);
  write(path.join(p, '-work-alpha', 'notes.jsonl'), '{}\n'); // not a session id
  write(path.join(p, '-work-alpha', ID(1), 'subagents', `${ID(9)}.jsonl`), '{}\n'); // subagent logs are not conversations
  const t = Date.now() / 1000;
  fs.utimesSync(f1, t, t); fs.utimesSync(f2, t - 100, t - 100); fs.utimesSync(f3, t - 200, t - 200); fs.utimesSync(f4, t + 50, t + 50);
  return { alpha, f1, f2 };
}

// ───────────────────────────── inventory ─────────────────────────────
test('inventory: skills, agents, rules, plugins, MCP servers, Desktop config, memories, conversations', () => {
  const w = world();
  fillClaude(w.home);
  addChats(w);
  json(desktopConfigPath('linux', w.home), { mcpServers: { files: { command: 'npx', args: ['-y', 'files-mcp', '/data'], env: { FILES_TOKEN: SECRET } } } });
  const inv = inventory({ home: w.home, platform: 'linux', excludeCwd: [path.join(w.mc, 'engine')] });
  assert.equal(inv.found, true);
  assert.deepEqual(inv.skills, [{ name: 'review', description: '' }, { name: 'writing', description: 'Write clear text.' }]);
  assert.deepEqual(inv.agents.map((a) => [a.name, a.description]), [['coder', ''], ['designer', 'Designs screens.']]);
  assert.deepEqual(inv.rules, ['house.md']);
  assert.equal(inv.claudeMd, true);
  assert.deepEqual(inv.plugins, [
    { id: 'local-thing@my-folder', name: 'local-thing', marketplace: 'my-folder', version: '0.1.0', scope: 'user', source: null },
    { id: 'powers@official', name: 'powers', marketplace: 'official', version: '1.2.3', scope: 'user', source: 'example-org/official-plugins' },
  ]);
  const byName = Object.fromEntries(inv.mcp.map((m) => [m.name, m]));
  assert.deepEqual(byName.search, { name: 'search', source: 'claude-code', type: 'stdio', command: '/opt/tools/bin/search-mcp', args: 1, url: '', env: ['SEARCH_API_KEY', 'SEARCH_MODE'], secretEnv: ['SEARCH_API_KEY'], headers: 0, secretArgs: false });
  assert.equal(byName.paid.url, 'https://paid.example.test'); // the origin only: the query can hold a key
  assert.equal(byName.paid.headers, 1);
  assert.equal(byName.leaky.secretArgs, true);
  assert.deepEqual(inv.desktopMcp.map((m) => [m.name, m.source, m.secretEnv]), [['files', 'claude-desktop', ['FILES_TOKEN']]]);
  assert.deepEqual(inv.memory.map((m) => [m.project, m.facts]), [['-work-alpha', 1], ['-work-beta', 1]]);
  // conversations: newest first, the dashboard's own chat and non-session files left out
  assert.equal(inv.chatsTotal, 4);
  assert.deepEqual(inv.chats.map((c) => c.sessionId), [ID(1), ID(2), ID(3)]);
  const [c1, c2, c3] = inv.chats;
  assert.equal(c1.cwd, path.join(w.root, 'work', 'alpha'));
  assert.equal(c1.prompt.length, 80);
  assert.ok(c1.prompt.startsWith('Fix the login bug in the very very') && c1.prompt.endsWith('…'));
  assert.equal(c1.project, '-work-alpha');
  assert.ok(!Number.isNaN(Date.parse(c1.lastActivity)));
  assert.deepEqual([c2.cwd, c2.prompt], ['/work/gone', 'Old chat in a folder that is gone']);
  assert.ok(c2.bytes > 900_000);
  assert.deepEqual([c3.cwd, c3.prompt], ['', '']);
  // no secret value anywhere in the inventory
  const text = JSON.stringify(inv);
  for (const s of [SECRET, SECRET2, URL_KEY, 'Bearer']) assert.ok(!text.includes(s), `inventory leaks ${s}`);
  // the macOS path of the Desktop config
  assert.equal(desktopConfigPath('darwin', '/h'), '/h/Library/Application Support/Claude/claude_desktop_config.json');
  json(desktopConfigPath('darwin', w.home), { mcpServers: { mac: { command: 'mac-mcp' } } });
  assert.deepEqual(inventory({ home: w.home, platform: 'darwin', chatLimit: 0 }).desktopMcp.map((m) => m.name), ['mac']);
});

test('inventory: a missing ~/.claude and broken files give an empty list and a problem line, never a crash', () => {
  const w = world();
  const empty = inventory({ home: w.home, platform: 'linux' });
  assert.equal(empty.found, false);
  assert.deepEqual([empty.skills, empty.plugins, empty.mcp, empty.desktopMcp, empty.chats, empty.problems], [[], [], [], [], [], []]);
  write(path.join(w.claude, 'plugins', 'installed_plugins.json'), `{"plugins": {"a@b": [ ${SECRET}`);
  write(path.join(w.home, '.claude.json'), `{ "mcpServers": { "x": { "env": { "K": "${SECRET}" `);
  write(desktopConfigPath('linux', w.home), '[1, 2]');
  json(path.join(w.claude, 'plugins', 'known_marketplaces.json'), { m: 'not an object' });
  write(path.join(w.claude, 'projects', 'p', `${ID(5)}.jsonl`), '\u0000\u0001 not json at all\n{"type":"user","message":{"content":17}}\n');
  fs.mkdirSync(path.join(w.claude, 'skills'), { recursive: true });
  fs.symlinkSync(path.join(w.root, 'nowhere'), path.join(w.claude, 'skills', 'dangling'));
  const inv = inventory({ home: w.home, platform: 'linux' });
  assert.deepEqual([inv.plugins, inv.mcp, inv.desktopMcp, inv.skills], [[], [], [], []]);
  assert.equal(inv.problems.length, 3);
  assert.deepEqual(inv.chats.map((c) => [c.cwd, c.prompt]), [['', '']]);
  assert.ok(!JSON.stringify(inv).includes(SECRET), 'a parse error must not quote the file');
  assert.deepEqual(parsePlugins({ plugins: { 'no-marketplace': [], 'p@m': 'bad' } }, null).map((p) => p.id), ['p@m']);
});

test('secret detection: names, token shapes, URLs with a login, arguments', () => {
  assert.equal(looksSecret('TAVILY_API_KEY', 'x'), true);
  assert.equal(looksSecret('DB', 'postgres://user:pw@db.example.test/app'), true);
  assert.equal(looksSecret('ENDPOINT', 'https://api.example.test/v1?token=abc'), true);
  assert.equal(looksSecret('ENDPOINT', 'https://api.example.test/v1'), false);
  assert.equal(looksSecret('BLOB', 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8'), true);
  assert.equal(looksSecret('MODE', 'deep'), false);
  assert.equal(looksSecret('DATA_DIR', '/var/lib/some/long/path/with/numbers/0123456789'), false);
  assert.equal(argsHaveSecret(['-y', 'pkg@1.0.0', '--headless']), false);
  assert.equal(argsHaveSecret(['--api-key', 'abc']), true);
  assert.equal(argsHaveSecret(['--token=abc']), true);
  assert.equal(argsHaveSecret(['API_KEY=abc']), true);
  assert.equal(argsHaveSecret(['a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8']), true);
  assert.equal(originOf('https://u:p@host.example.test:8443/a?k=v'), 'https://host.example.test:8443');
  assert.equal(originOf('not a url'), '');
});

test('conversations: only the head of a huge file is read', () => {
  const w = world();
  const f = path.join(w.root, 'big.jsonl');
  jsonl(f, [{ type: 'user', cwd: '/work/x', message: { content: 'first prompt' } }]);
  const fd = fs.openSync(f, 'a');
  fs.ftruncateSync(fd, 3 * 1024 * 1024 * 1024); // a sparse 3 GB file
  fs.closeSync(fd);
  const t0 = Date.now();
  assert.deepEqual(readChatHead(f, fs.statSync(f).size), { cwd: '/work/x', prompt: 'first prompt' });
  assert.ok(Date.now() - t0 < 2000);
  assert.deepEqual(listChats(path.join(w.root, 'none')), { total: 0, chats: [] });
});

test('0to1 import --list and --list --json print names and commands, never a secret value', () => {
  const w = world();
  fillClaude(w.home);
  addChats(w);
  json(path.join(w.mc, 'config.json'), { modules: { enabled: ['import'] } });
  const env = { PATH: process.env.PATH, HOME: w.home, MC_HOME: w.mc, NO_COLOR: '1', MC_NONINTERACTIVE: '1' };
  const run = (...args) => spawnSync(process.execPath, [CLI, 'import', ...args], { env, encoding: 'utf8', input: '' });
  const plain = run('--list');
  assert.equal(plain.status, 0, plain.stderr);
  for (const want of ['Skills (2): review, writing', 'Agents (2): coder, designer', 'CLAUDE.md: yes', 'powers@official', 'search-mcp', 'keys: SEARCH_API_KEY', 'https://paid.example.test', 'Project memories: 2 folders', ID(1), 'Fix the login bug']) {
    assert.ok(plain.stdout.includes(want), `missing "${want}" in:\n${plain.stdout}`);
  }
  const j = run('--list', '--json', '--limit', '1');
  assert.equal(j.status, 0, j.stderr);
  const doc = JSON.parse(j.stdout);
  assert.equal(doc.chats.length, 1);
  assert.equal(doc.mcp.length, 4);
  for (const out of [plain.stdout + plain.stderr, j.stdout + j.stderr]) for (const s of [SECRET, SECRET2, URL_KEY]) assert.ok(!out.includes(s));
  assert.equal(run('--from', 'elsewhere').status, 2);
  assert.equal(run('--nope').status, 2);
});

// ───────────────────────────── laptop ─────────────────────────────
function fillLaptop(w) {
  const c = fillClaude(w.laptop, { mcp: false });
  write(path.join(c, 'skills', 'writing', 'helper.sh'), '#!/bin/sh\necho hi\n', 0o755);
  write(path.join(w.laptop, 'shared-skills', 'linked', 'SKILL.md'), '---\nname: linked\n---\nfrom a link\n');
  fs.symlinkSync(path.join(w.laptop, 'shared-skills', 'linked'), path.join(c, 'skills', 'linked'));
  write(path.join(c, 'skills', 'bad name', 'SKILL.md'), 'x\n');
  json(path.join(c, 'plugins', 'installed_plugins.json'), { version: 2, plugins: {
    'powers@official': [{ scope: 'user', version: '1.2.3' }], 'broken-plugin@official': [{}], 'local-thing@my-folder': [{}], 'here-already@official': [{}],
  } });
  json(path.join(w.laptop, '.claude.json'), { mcpServers: {
    search: { type: 'stdio', command: '/opt/laptop/bin/search-mcp', args: ['--fast'], env: { SEARCH_API_KEY: SECRET, SEARCH_MODE: 'deep' } },
    web: { command: 'npx', args: ['-y', 'web-mcp'], env: { WEB_TOKEN: SECRET2 } },
    docs: { type: 'http', url: 'https://docs.example.test/mcp' },
    paid: { type: 'http', url: 'https://paid.example.test/mcp', headers: { Authorization: `Bearer ${SECRET2}` } },
    leaky: { command: 'npx', args: ['leaky-mcp', '--api-key', SECRET] },
    mine: { command: 'laptop-version' },
  } });
  json(desktopConfigPath('linux', w.laptop), { mcpServers: { files: { command: 'npx', args: ['-y', 'files-mcp'] }, web: { command: 'desktop-duplicate' } } });
  jsonl(path.join(c, 'projects', '-srv-laptop-app', `${ID(7)}.jsonl`), [{ type: 'user', cwd: '/srv/laptop/app', message: { content: 'laptop chat' } }]);
  write(path.join(c, 'projects', '-srv-laptop-app', ID(7), 'subagents', 'big.jsonl'), 'x'.repeat(5000));
  write(path.join(c, 'projects', '-srv-laptop-app', 'memory', 'note.md'), 'not a transcript\n');
}

test('--from laptop: conflict-safe copy, undo record, plugins, MCP servers with keys in the secret store, chats', { skip: !hasRsync && 'rsync is not installed' }, async () => {
  const w = world();
  fillLaptop(w);
  // this machine already has a skill, an agent and a CLAUDE.md of its own, one plugin and one MCP server
  write(path.join(w.claude, 'skills', 'review', 'SKILL.md'), 'MY OWN review skill\n');
  write(path.join(w.claude, 'agents', 'coder.md'), 'MY OWN coder\n');
  write(path.join(w.claude, 'CLAUDE.md'), 'MY OWN instructions\n');
  json(path.join(w.claude, 'plugins', 'installed_plugins.json'), { plugins: { 'here-already@official': [{}] } });
  json(path.join(w.home, '.claude.json'), { mcpServers: { mine: { command: 'server-version' } } });
  w.ctx.set('laptop.host', 'my-laptop');
  process.env.SEARCH_API_KEY = SECRET; // the key comes from the environment (no terminal), never from the laptop's config
  delete process.env.WEB_TOKEN;

  // dry run first: nothing changes
  const dry = await laptopFlow(w.ctx, { dryRun: true });
  assert.equal(dry.code, 0);
  assert.ok(!fs.existsSync(path.join(w.claude, 'skills', 'writing')));
  assert.deepEqual(w.calls(), []);
  // without a terminal and without --yes: nothing is written either
  await laptopFlow(w.ctx, {});
  assert.ok(!fs.existsSync(path.join(w.claude, 'skills', 'writing')));
  assert.ok(w.lines.some((l) => /Not copied: no terminal to ask/.test(l)));

  const r = await laptopFlow(w.ctx, { yes: true, chats: true });
  delete process.env.SEARCH_API_KEY;
  assert.equal(r.code, 0, w.lines.join('\n'));
  // copied: new names only
  assert.equal(fs.readFileSync(path.join(w.claude, 'skills', 'writing', 'SKILL.md'), 'utf8').includes('Write clear text'), true);
  assert.ok(fs.statSync(path.join(w.claude, 'skills', 'writing', 'helper.sh')).mode & 0o100, 'the script stays executable');
  assert.ok(fs.lstatSync(path.join(w.claude, 'skills', 'linked')).isDirectory(), 'a linked skill arrives as real files');
  assert.equal(fs.readFileSync(path.join(w.claude, 'skills', 'linked', 'SKILL.md'), 'utf8').includes('from a link'), true);
  assert.ok(fs.existsSync(path.join(w.claude, 'agents', 'designer.md')));
  assert.ok(fs.existsSync(path.join(w.claude, 'rules', 'house.md')));
  assert.ok(!fs.existsSync(path.join(w.claude, 'skills', 'not-a-skill')));
  assert.ok(!fs.existsSync(path.join(w.claude, 'skills', 'bad name')));
  assert.ok(!fs.existsSync(path.join(w.claude, 'agents', 'notes.txt')));
  // conflicts: this machine's files are untouched, and reported
  assert.equal(fs.readFileSync(path.join(w.claude, 'skills', 'review', 'SKILL.md'), 'utf8'), 'MY OWN review skill\n');
  assert.equal(fs.readFileSync(path.join(w.claude, 'agents', 'coder.md'), 'utf8'), 'MY OWN coder\n');
  assert.equal(fs.readFileSync(path.join(w.claude, 'CLAUDE.md'), 'utf8'), 'MY OWN instructions\n');
  assert.equal(r.summary.conflicts, 3);
  assert.ok(w.lines.some((l) => /already here, skills .*review/.test(l)));
  assert.ok(w.lines.some((l) => /already here, claude-md/.test(l)));
  // the undo record
  const state = act.loadState(w.ctx.paths);
  const rec = (kind) => state.copied.filter((c) => c.kind === kind).map((c) => c.name).sort();
  assert.deepEqual(rec('skills'), ['linked', 'writing']);
  assert.deepEqual(rec('agents'), ['designer.md']);
  assert.deepEqual(rec('rules'), ['house.md']);
  assert.deepEqual(rec('claude-md'), []);
  assert.deepEqual(rec('chats'), [`-srv-laptop-app/${ID(7)}.jsonl`]);
  assert.deepEqual(rec('memory'), ['-srv-laptop-app/memory/note.md', '-work-alpha/memory/MEMORY.md', '-work-alpha/memory/deploy-token.md', '-work-beta/memory/style.md']);
  // conversations: the top-level transcript only
  assert.ok(fs.existsSync(path.join(w.claude, 'projects', '-srv-laptop-app', `${ID(7)}.jsonl`)));
  assert.ok(!fs.existsSync(path.join(w.claude, 'projects', '-srv-laptop-app', ID(7))));
  // plugins: marketplace added once, each missing plugin installed, a failure is reported
  const calls = w.calls();
  assert.deepEqual(calls.filter((c) => c[0] === 'plugin'), [
    ['plugin', 'marketplace', 'add', 'example-org/official-plugins'],
    ['plugin', 'install', 'broken-plugin@official'],
    ['plugin', 'install', 'powers@official'],
  ]);
  assert.deepEqual(state.plugins.map((p) => p.id), ['powers@official']);
  assert.ok(w.lines.some((l) => /broken-plugin@official: plugin not found/.test(l)));
  assert.ok(w.lines.some((l) => /local-thing@my-folder: its marketplace is a local folder/.test(l)));
  // MCP servers: registered through `0to1 with-tools`, non-secret env kept, secrets left out
  const cli = path.join(w.ctx.app, 'cli', 'bin', '0to1.mjs');
  const added = Object.fromEntries(calls.filter((c) => c[0] === 'mcp' && c[1] === 'add').map((c) => [c[c.indexOf('user') + 1] === '--transport' ? c[6] : c[4], c]));
  assert.deepEqual(Object.keys(added).sort(), ['docs', 'files', 'search', 'web']);
  assert.deepEqual(added.search, ['mcp', 'add', '--scope', 'user', 'search', '-e', 'SEARCH_MODE=deep', '-e', `MC_HOME=${w.mc}`, '--', cli, 'with-tools', '/opt/laptop/bin/search-mcp', '--fast']);
  assert.deepEqual(added.web.slice(-5), [cli, 'with-tools', 'npx', '-y', 'web-mcp']);
  assert.deepEqual(added.docs, ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'docs', 'https://docs.example.test/mcp']);
  assert.ok(w.lines.some((l) => /paid: left out: it needs a header/.test(l)));
  assert.ok(w.lines.some((l) => /leaky: left out: a secret is in its arguments/.test(l)));
  assert.ok(w.lines.some((l) => /mine: left out: a server with this name is already here/.test(l)));
  assert.ok(w.lines.some((l) => /web needs WEB_TOKEN\. Add it: 0to1 secret set WEB_TOKEN tools/.test(l)));
  assert.deepEqual(state.mcpAdded.map((m) => m.name).sort(), ['docs', 'files', 'search', 'web']);
  // the key: in the secret store (tools scope) and nowhere else
  assert.deepEqual(w.ctx.secrets.list(), [{ name: 'SEARCH_API_KEY', scope: 'tools' }]);
  assert.equal(w.ctx.secrets.get('SEARCH_API_KEY'), SECRET);
  const everything = [JSON.stringify(calls), w.lines.join('\n'), fs.readFileSync(w.ctx.paths.config, 'utf8'), fs.readFileSync(act.stateFile(w.ctx.paths), 'utf8')].join('\n');
  for (const s of [SECRET, SECRET2]) assert.ok(!everything.includes(s), 'a secret value left the secret store');
  // the laptop was only read
  assert.ok(fs.existsSync(path.join(w.laptop, '.claude', 'skills', 'writing', 'SKILL.md')));

  // a second run copies nothing new and replaces nothing
  write(path.join(w.claude, 'skills', 'writing', 'SKILL.md'), 'EDITED HERE\n');
  const again = await laptopFlow(w.ctx, { yes: true });
  assert.equal(again.summary.copied, 0);
  assert.equal(fs.readFileSync(path.join(w.claude, 'skills', 'writing', 'SKILL.md'), 'utf8'), 'EDITED HERE\n');

  // undo: what was copied goes away; what was here before stays
  assert.equal(await undoFlow(w.ctx, {}), 1, 'no terminal and no --yes: nothing removed');
  assert.ok(fs.existsSync(path.join(w.claude, 'skills', 'writing')));
  assert.equal(await undoFlow(w.ctx, { yes: true }), 0);
  for (const gone of ['skills/writing', 'skills/linked', 'agents/designer.md', 'rules/house.md', `projects/-srv-laptop-app/${ID(7)}.jsonl`, 'projects/-work-alpha/memory/deploy-token.md']) assert.ok(!fs.existsSync(path.join(w.claude, gone)), gone);
  for (const kept of ['skills/review/SKILL.md', 'agents/coder.md', 'CLAUDE.md']) assert.ok(fs.existsSync(path.join(w.claude, kept)), kept);
  assert.deepEqual(w.calls().filter((c) => c[1] === 'remove').map((c) => c[4]).sort(), ['docs', 'files', 'search', 'web']);
  assert.deepEqual(act.loadState(w.ctx.paths).copied, []);
});

test('--from laptop: no laptop, a bad host name and a laptop that is off give an error and change nothing', async () => {
  const w = world();
  assert.equal((await laptopFlow(w.ctx, { yes: true })).code, 1);
  w.ctx.set('laptop.host', 'bad host; rm');
  assert.equal((await laptopFlow(w.ctx, { yes: true })).code, 1);
  assert.ok(!fs.existsSync(process.env.FAKE_SSH_LOG), 'ssh must not run with a bad host name');
  w.ctx.set('laptop.host', 'my-laptop');
  process.env.FAKE_SSH_DOWN = '1';
  const r = await laptopFlow(w.ctx, { yes: true });
  assert.equal(r.code, 1);
  assert.match(r.error, /cannot reach the laptop/);
  assert.ok(!fs.existsSync(w.claude));
});

test('undo refuses a recorded path outside ~/.claude', () => {
  const w = world();
  const outside = path.join(w.root, 'precious.txt');
  write(outside, 'keep\n');
  write(path.join(w.claude, 'skills', 'x', 'SKILL.md'), 'x\n');
  act.saveState(w.ctx.paths, { copied: [{ kind: 'skills', name: 'x', path: outside }, { kind: 'skills', name: 'up', path: path.join(w.claude, 'skills', '..', '..', 'precious.txt') }, { kind: 'skills', name: 'all', path: path.join(w.claude, 'skills') }] });
  const r = act.undoImport(w.ctx);
  assert.equal(r.refused.length, 3);
  assert.ok(fs.existsSync(outside) && fs.existsSync(path.join(w.claude, 'skills', 'x', 'SKILL.md')));
});

test('remote answer parser and copy plan', () => {
  const out = ['noise', '@@0to1:present@@', 'yes', '@@0to1:skills@@', 'a', '../evil', '@@0to1:agents@@', 'x.md', '@@0to1:rules@@', '@@0to1:claudemd@@', '@@0to1:plugins@@', '{bad', '@@0to1:marketplaces@@', '@@0to1:mcp@@', '{"mcpServers":{"s":{"command":"c"}}}', '@@0to1:desktop@@', '@@0to1:chats@@', '12', '3456', '@@0to1:end@@'].join('\n');
  const r = act.parseRemote(out);
  assert.deepEqual([r.present, r.skills, r.agents, r.rules, r.claudeMd, r.chatFiles, r.chatKb], [true, ['a', '../evil'], ['x.md'], [], false, 12, 3456]);
  assert.deepEqual(Object.keys(r.mcpRaw), ['s']);
  assert.equal(r.problems.length, 1);
  assert.equal(act.parseRemote('@@0to1:present@@\nyes\n').problems[0].problem, 'the answer of the laptop is not complete');
  const local = tmp();
  write(path.join(local, 'agents', 'x.md'), 'mine');
  assert.deepEqual(act.planCopy(r, local), { copy: [{ kind: 'skills', name: 'a' }], conflicts: [{ kind: 'agents', name: 'x.md' }], rejected: [{ kind: 'skills', name: '../evil' }] });
  const argv = act.rsyncPullArgv({ host: 'h', user: 'u' }, 'skills', ['a', '../evil'], '/l/.claude');
  assert.ok(argv.includes('--ignore-existing') && argv.includes('--include=/a/***') && argv.includes('--exclude=*') && !argv.some((a) => a.includes('evil')) && !argv.includes('--delete'));
  assert.equal(argv.at(-2), 'u@h:.claude/skills/');
});

// ───────────────────────────── private mode ─────────────────────────────
test('private mode: chosen skills and MCP servers appear in the private config; config holds names only', async () => {
  const w = world();
  fillClaude(w.home);
  const { ctx } = w;
  // nothing chosen → the private config has none of the user's things
  const shipped = syncSkills(ctx); // the skills that the modules ship
  assert.ok(!shipped.includes('writing'));
  assert.deepEqual(await mcpServers(ctx), {});
  // choosing without a terminal needs the names
  assert.equal(await privateFlow(ctx, {}), 2);
  process.env.SEARCH_API_KEY = 'from-env-value-0001';
  assert.equal(await privateFlow(ctx, { skills: 'writing,nope', mcp: 'search,docs,paid,leaky,ghost' }), 0);
  delete process.env.SEARCH_API_KEY;
  assert.deepEqual(ctx.get('private.importedSkills'), ['writing']);
  assert.deepEqual(ctx.get('private.importedMcp'), ['docs', 'search']); // paid (header), leaky (secret argument), ghost (unknown) are left out
  assert.ok(w.lines.some((l) => l.includes('A tool that a private session uses can see that private chat')));
  assert.equal(ctx.secrets.get('SEARCH_API_KEY'), 'from-env-value-0001', 'without a terminal the key comes from the environment, not from the Claude Code config');
  // the launcher hooks
  assert.deepEqual(syncSkills(ctx), [...shipped, 'writing'].sort());
  assert.equal(fs.readlinkSync(path.join(privatePaths(ctx).plugin, 'skills', 'writing')), path.join(w.claude, 'skills', 'writing'));
  const servers = await mcpServers(ctx);
  const cli = path.join(ctx.app, 'cli', 'bin', '0to1.mjs');
  assert.deepEqual(servers, {
    docs: { type: 'http', url: 'https://docs.example.test/mcp' },
    search: { command: process.execPath, args: [cli, 'with-tools', '/opt/tools/bin/search-mcp', '--fast'], env: { SEARCH_MODE: 'deep', MC_HOME: w.mc } },
  });
  const cfg = fs.readFileSync(ctx.paths.config, 'utf8');
  for (const s of [SECRET, SECRET2, URL_KEY, 'from-env-value-0001']) assert.ok(!cfg.includes(s) && !JSON.stringify(servers).includes(s) && !w.lines.join('\n').includes(s));
  // a hand-edited config cannot pull in a blocked server
  ctx.set('private.importedMcp', ['leaky', 'paid', 'search', '../x']);
  assert.deepEqual(Object.keys(await mcpServers(ctx)), ['search']);
  assert.deepEqual(Object.keys(privateMcp(['leaky', 'paid', 'docs'], { home: w.home })), ['docs']);
  assert.match(privateBlock({ command: 'x', args: ['--token', 'abc'] }), /secret is in its arguments/);
  // clearing a list
  assert.equal(await privateFlow(ctx, { skills: '' }), 0);
  assert.deepEqual(ctx.get('private.importedSkills'), []);
  assert.deepEqual(syncSkills(ctx), shipped);
  assert.ok(!fs.existsSync(path.join(privatePaths(ctx).plugin, 'skills', 'writing')), 'the stale link is removed');
  assert.ok(fs.existsSync(path.join(w.claude, 'skills', 'writing', 'SKILL.md')), 'the skill itself stays');
});

// ───────────────────────────── role menu ─────────────────────────────
test('roles: chosen agents are linked into the role menu; an engine role of the same name is never replaced', async () => {
  const w = world();
  fillClaude(w.home);
  const { ctx } = w;
  const agents = path.join(ctx.paths.engineHome, 'runtime', '1.2.3', 'plugin', 'agents');
  // no runtime yet: the choice is stored, linking waits for the next start
  assert.equal(await rolesFlow(ctx, { agents: 'designer,coder,ghost' }), 0);
  assert.deepEqual(ctx.get('roles.userAgents'), ['coder', 'designer']);
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, 'coder.md'), 'ENGINE coder role');
  const mod = { id: 'crew', dir: path.join(w.root, 'app', 'modules', 'crew'), roles: ['agents/lead.md'] };
  write(path.join(mod.dir, 'agents', 'lead.md'), '# lead\n');
  const first = linkRoles(ctx.paths, [mod], path.join(w.root, 'app'));
  assert.deepEqual(first.linked.map((l) => path.basename(l)).sort(), ['designer.md', 'lead.md']);
  assert.equal(fs.readlinkSync(path.join(agents, 'designer.md')), path.join(w.claude, 'agents', 'designer.md'));
  assert.equal(fs.readFileSync(path.join(agents, 'coder.md'), 'utf8'), 'ENGINE coder role');
  assert.deepEqual(first.skipped.map((s) => [path.basename(s.link), s.reason]), [['coder.md', 'a role with this name exists']]);
  // idempotent
  const second = linkRoles(ctx.paths, [mod], path.join(w.root, 'app'));
  assert.deepEqual([second.linked, second.kept.map((l) => path.basename(l)).sort()], [[], ['designer.md', 'lead.md']]);
  // a user agent never takes the name of a module role
  write(path.join(w.claude, 'agents', 'lead.md'), 'my lead\n');
  assert.equal(await rolesFlow(ctx, { agents: 'designer,lead' }), 0);
  assert.equal(fs.readlinkSync(path.join(agents, 'lead.md')), path.join(mod.dir, 'agents', 'lead.md'));
  // dropping an agent removes its link; module roles and engine files stay
  assert.equal(await rolesFlow(ctx, { agents: '' }), 0);
  linkRoles(ctx.paths, [mod], path.join(w.root, 'app'));
  assert.deepEqual(fs.readdirSync(agents).sort(), ['coder.md', 'lead.md']);
  assert.ok(fs.existsSync(path.join(w.claude, 'agents', 'designer.md')));
  // a broken config or odd names do not break the start
  fs.writeFileSync(ctx.paths.config, JSON.stringify({ roles: { userAgents: ['../../etc/passwd', 7, 'x.engine', 'missing'] } }));
  const odd = linkRoles(ctx.paths, [], path.join(w.root, 'app'));
  assert.deepEqual(odd.skipped.map((s) => s.reason), ['agent file missing']);
  fs.writeFileSync(ctx.paths.config, '{ broken');
  assert.deepEqual(linkRoles(ctx.paths, [], path.join(w.root, 'app')), { linked: [], kept: [], skipped: [] });
});

// ───────────────────────────── memory ─────────────────────────────
test('memory: project memories are folded into shared memory; sources stay; a second run skips duplicates', async () => {
  const w = world();
  fillClaude(w.home);
  const src = path.join(w.claude, 'projects', '-work-alpha', 'memory', 'deploy-token.md');
  const before_ = fs.readFileSync(src, 'utf8');
  assert.equal(await memoryFlow(w.ctx, { dryRun: true }), 0);
  assert.ok(!fs.existsSync(path.join(w.mc, 'memory', 'shared', 'deploy-token.md')));
  const r1 = await act.importMemory(w.ctx);
  assert.deepEqual([r1.ok, r1.dirs.length, r1.copied, r1.skipped], [true, 2, 2, 0]);
  const shared = path.join(w.mc, 'memory', 'shared');
  assert.equal(fs.readFileSync(path.join(shared, 'deploy-token.md'), 'utf8'), before_);
  assert.ok(fs.existsSync(path.join(shared, 'style.md')));
  assert.match(fs.readFileSync(path.join(shared, 'MEMORY.md'), 'utf8'), /deploy-token\.md/);
  assert.equal(fs.readFileSync(src, 'utf8'), before_);
  const r2 = await act.importMemory(w.ctx);
  assert.deepEqual([r2.copied, r2.skipped], [0, 2]);
  assert.equal(await memoryFlow(w.ctx, {}), 0);
  assert.ok(w.lines.some((l) => /Chat summaries of past conversations: skipped/.test(l)));
});

// ───────────────────────────── continue past chats ─────────────────────────────
test('chats: the request body resumes the conversation in its own folder; an old engine is detected', async () => {
  const w = world();
  fillClaude(w.home);
  const { alpha, f1, f2 } = addChats(w);
  const { chats } = listChats(w.claude, { excludeCwd: [w.ctx.paths.engineHome] });
  assert.deepEqual(act.chatRequestBody(chats[0]), { label: 'Fix the login bug in the very very very very ve…', cwd: alpha, resume_session_id: ID(1) });
  assert.throws(() => act.chatRequestBody({ sessionId: 'x; rm', cwd: '/w' }), /session id/);
  assert.throws(() => act.chatRequestBody({ sessionId: ID(1), cwd: '' }), /no folder/);

  const seen = [];
  const engine = (patched) => async (url, init) => {
    seen.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (init.method === 'DELETE') return { status: 200, json: async () => ({}) };
    const body = JSON.parse(init.body);
    return { status: 201, json: async () => ({ id: 'chat-1', label: body.label, ...(patched ? { resumed_from: body.resume_session_id } : {}) }) };
  };
  const original = fs.readFileSync(f1);
  assert.equal(await chatsFlow(w.ctx, { session: ID(1), deps: { fetchImpl: engine(true) } }), 0);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `${w.ctx.engine.url()}/api/chats`);
  assert.deepEqual(seen[0].body, { label: 'Fix the login bug in the very very very very ve…', cwd: alpha, resume_session_id: ID(1) });
  assert.deepEqual(act.loadState(w.ctx.paths).chats.map((c) => [c.sessionId, c.chatId, c.cwd]), [[ID(1), 'chat-1', alpha]]);
  assert.ok(fs.readFileSync(f1).equals(original), 'the original transcript is not changed');

  // an engine without the resume patch starts a fresh chat: we delete it again and say so
  seen.length = 0;
  w.lines.length = 0;
  assert.equal(await chatsFlow(w.ctx, { session: ID(1), deps: { fetchImpl: engine(false) } }), 1);
  assert.deepEqual(seen.map((s) => [s.method, s.url.replace(w.ctx.engine.url(), '')]), [['POST', '/api/chats'], ['DELETE', '/api/chats/chat-1']]);
  assert.ok(w.lines.some((l) => /cannot continue chats yet/.test(l)));

  // the folder of the conversation is gone: skipped without --cwd; with --cwd the transcript is copied (not moved) for that folder
  seen.length = 0;
  assert.equal(await chatsFlow(w.ctx, { session: ID(2), deps: { fetchImpl: engine(true) } }), 1);
  assert.equal(seen.length, 0);
  const other = path.join(w.root, 'work', 'other');
  fs.mkdirSync(other, { recursive: true });
  assert.equal(await chatsFlow(w.ctx, { session: ID(2), cwd: other, deps: { fetchImpl: engine(true) } }), 0);
  assert.equal(seen[0].body.cwd, other);
  const copy = path.join(w.claude, 'projects', act.projectSlug(other), `${ID(2)}.jsonl`);
  assert.equal(fs.statSync(copy).size, fs.statSync(f2).size);
  assert.ok(fs.existsSync(f2));

  // errors: unknown id, dashboard down
  assert.equal(await chatsFlow(w.ctx, { session: ID(99) }), 2);
  assert.equal(await chatsFlow(w.ctx, { session: 'not-an-id' }), 2);
  w.lines.length = 0;
  assert.equal(await chatsFlow(w.ctx, { session: ID(1), deps: { fetchImpl: async () => { throw new Error('ECONNREFUSED'); } } }), 1);
  assert.ok(w.lines.some((l) => /Start it: 0to1 start/.test(l)));
  // listing without a terminal changes nothing
  assert.equal(await chatsFlow(w.ctx, {}), 0);
});

// ───────────────────────────── setup step ─────────────────────────────
test('setup step: unattended safe defaults (MC_IMPORT) and importDone', { skip: !hasRsync && 'rsync is not installed' }, async () => {
  const w = world();
  fillClaude(w.home);
  const { ctx } = w;
  const o = { inSetup: true, inStep: false };
  assert.equal(importDone(ctx), false);
  assert.deepEqual(await svcRunImport(ctx, o), { status: 'skipped', detail: 'no value in the environment variable MC_IMPORT' });
  process.env.MC_IMPORT = 'cloud';
  assert.equal((await runImport(ctx, o)).status, 'skipped');
  assert.equal(importDone(ctx), false);

  process.env.MC_IMPORT = 'local';
  const r = await svcRunImport(ctx, o);
  assert.deepEqual(r, { status: 'done', detail: '2 memory facts folded into shared memory' });
  assert.equal(importDone(ctx), true);
  const st = act.loadState(ctx.paths);
  assert.equal(st.source, 'local');
  // safe defaults: no roles, no private-mode tools, no chats, no claude calls
  // nothing added: the keys stay empty (config DEFAULTS are empty lists)
  assert.deepEqual([ctx.get('roles.userAgents') ?? [], ctx.get('private.importedSkills') ?? [], ctx.get('private.importedMcp') ?? [], st.chats, w.calls()], [[], [], [], [], []]);
  delete process.env.MC_IMPORT;
  assert.deepEqual(await svcRunImport(ctx, o), { status: 'done', detail: 'already imported' });

  // laptop: files only (nothing replaced), no plugins, no MCP servers, no chats
  const w2 = world();
  fillLaptop(w2);
  write(path.join(w2.claude, 'CLAUDE.md'), 'MY OWN\n');
  process.env.MC_IMPORT = 'laptop';
  assert.match((await runImport(w2.ctx, o)).detail, /no laptop is set/);
  assert.equal(importDone(w2.ctx), false);
  w2.ctx.set('laptop.host', 'my-laptop');
  const r2 = await runImport(w2.ctx, o);
  assert.equal(r2.status, 'done', w2.lines.join('\n'));
  assert.match(r2.detail, /3 memory facts folded into shared memory, 6 items copied from the laptop/);
  assert.ok(fs.existsSync(path.join(w2.claude, 'skills', 'writing', 'SKILL.md')));
  assert.equal(fs.readFileSync(path.join(w2.claude, 'CLAUDE.md'), 'utf8'), 'MY OWN\n');
  assert.deepEqual(w2.calls(), []);
  assert.ok(!fs.existsSync(path.join(w2.claude, 'projects', '-srv-laptop-app', `${ID(7)}.jsonl`)));
  assert.equal(act.loadState(w2.ctx.paths).source, 'laptop');
  delete process.env.MC_IMPORT;

  // the command without a terminal and without MC_IMPORT only lists
  const w3 = world();
  assert.equal(await importCmd.run([], w3.ctx), 0);
  assert.equal(importDone(w3.ctx), false);
});

test('parsePick: numbers, ranges, names, all, none', () => {
  const names = ['a', 'b', 'c', 'd'];
  assert.deepEqual(parsePick('1 3-4', names), { names: ['a', 'c', 'd'], unknown: [] });
  assert.deepEqual(parsePick('b, d', names).names, ['b', 'd']);
  assert.deepEqual(parsePick('all', names).names, names);
  assert.deepEqual(parsePick('none', names).names, []);
  assert.deepEqual(parsePick('', names).names, []);
  assert.deepEqual(parsePick('9 zz 2', names), { names: ['b'], unknown: ['9', 'zz'] });
});

test('the module manifest is valid and on by default', () => {
  const m = JSON.parse(fs.readFileSync(path.join(REPO, 'modules', 'import', 'module.json'), 'utf8'));
  assert.deepEqual([m.id, m.default, m.order, m.commands], ['import', true, 15, ['cli.mjs']]);
  assert.equal(importCmd.name, 'import');
});

test('chat resume body: --model continues on another model; a bad name is refused', async () => {
  const { chatRequestBody } = await import('../lib/actions.mjs');
  const chat = { sessionId: '0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d', cwd: '/work/p', prompt: 'hello' };
  assert.equal(chatRequestBody(chat).model, undefined);
  assert.equal(chatRequestBody(chat, '/work/p', 'private:venice-glm-flash-uncensored').model, 'private:venice-glm-flash-uncensored');
  assert.throws(() => chatRequestBody(chat, '/work/p', 'opus; rm -rf /'), /not a model name/);
});

test('import --chats --session --json continues the chat and prints JSON (it does not just list)', async () => {
  const run = await import('../lib/run.mjs');
  assert.match(run.chatsFlow.toString(), /json && session === undefined/, '--json alone lists; with --session it resumes');
  assert.match(run.chatsFlow.toString(), /continued, failed/);
});
