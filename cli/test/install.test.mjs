// install.sh with --from (no network), a throwaway HOME, and the tools module helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sandbox, REPO, snapshot, REAL_HOME } from './helpers.mjs';
import { SERVERS, mcpAddArgs, parseMcpList, eligible } from '../../modules/tools/servers.mjs';

const INSTALL = path.join(REPO, 'install.sh');

test('install.sh --from: installs the app, links the command, is re-runnable, passes options to setup', () => {
  const before = snapshot(path.join(REAL_HOME, '.0to1'));
  const sb = sandbox(); // sb.app is the source "repo" (cli + fake modules)
  const appDir = path.join(sb.home, 'app');
  const binDir = path.join(sb.userHome, '.local', 'bin');
  const env = { ...sb.env, MC_ENGINE_BIN: sb.engine, MC_MODULES: 'crew' };
  const sh = (args, extra = {}) => {
    const r = spawnSync('bash', [INSTALL, ...args], { env: { ...env, ...extra }, input: '', encoding: 'utf8', timeout: 90000 });
    return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
  };

  const first = sh(['--from', sb.app, '--no-setup']);
  assert.equal(first.code, 0, first.all);
  assert.ok(fs.existsSync(path.join(appDir, 'cli', 'bin', '0to1.mjs')));
  assert.equal(fs.readlinkSync(path.join(binDir, '0to1')), path.join(appDir, 'cli', 'bin', '0to1.mjs'));
  assert.match(first.err, /is not on your PATH/);
  assert.match(first.out, /Next: 0to1 setup/);
  assert.equal(fs.existsSync(path.join(sb.home, 'config.json')), false, '--no-setup runs no setup');
  const viaLink = spawnSync(path.join(binDir, '0to1'), ['version'], { env, encoding: 'utf8' });
  assert.equal(viaLink.stdout.trim(), JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version, 'the linked command runs');

  // upgrade in place: a new file arrives, a removed file goes, then setup runs with --yes
  fs.writeFileSync(path.join(sb.app, 'NEW.txt'), 'new');
  fs.writeFileSync(path.join(appDir, 'OLD.txt'), 'old');
  const second = sh(['--from', sb.app, '--yes'], { PATH: `${binDir}:${env.PATH}` });
  assert.equal(second.code, 0, second.all);
  assert.doesNotMatch(second.err, /is not on your PATH/);
  assert.ok(fs.existsSync(path.join(appDir, 'NEW.txt')));
  assert.equal(fs.existsSync(path.join(appDir, 'OLD.txt')), false);
  assert.match(second.out, /0to1 Mission Control setup/);
  const cfg = JSON.parse(fs.readFileSync(path.join(sb.home, 'config.json'), 'utf8'));
  assert.deepEqual(cfg.modules.enabled, ['core', 'crew']);
  // links point into the installed app, not the source
  assert.equal(fs.readlinkSync(path.join(sb.userHome, '.claude', 'agents', 'designer.md')), path.join(appDir, 'modules', 'crew', 'agents', 'designer.md'));
  assert.ok(fs.existsSync(path.join(sb.home, 'bin', 'mc-engine')));

  // third run keeps settings
  fs.writeFileSync(path.join(sb.home, 'config.json'), JSON.stringify({ ...cfg, owner: { ...cfg.owner, name: 'Kept' } }));
  const third = sh(['--from', sb.app, '--yes']);
  assert.equal(third.code, 0, third.all);
  assert.equal(JSON.parse(fs.readFileSync(path.join(sb.home, 'config.json'), 'utf8')).owner.name, 'Kept');

  // uninstall removes the command link because it points into the app
  const un = spawnSync(process.execPath, [path.join(appDir, 'cli', 'bin', '0to1.mjs'), 'uninstall', '--yes'], { env, encoding: 'utf8', input: '' });
  assert.equal(un.status, 0, un.stdout + un.stderr);
  assert.equal(fs.existsSync(path.join(binDir, '0to1')), false);
  assert.equal(snapshot(path.join(REAL_HOME, '.0to1')), before, 'real ~/.0to1 is unchanged');
});

test('install.sh refuses a folder that is not the app, and keeps a real file named 0to1', () => {
  const sb = sandbox();
  const env = { ...sb.env };
  const bad = spawnSync('bash', [INSTALL, '--from', sb.root, '--no-setup'], { env, encoding: 'utf8', input: '' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /is not a Mission Control folder/);
  const binDir = path.join(sb.userHome, '.local', 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, '0to1'), 'my own script');
  const r = spawnSync('bash', [INSTALL, '--from', sb.app, '--no-setup'], { env, encoding: 'utf8', input: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(binDir, '0to1'), 'utf8'), 'my own script');
  assert.match(r.stderr, /exists and is not a link/);
});

test('install.sh is valid for bash and for POSIX sh syntax checks', () => {
  assert.equal(spawnSync('bash', ['-n', INSTALL]).status, 0);
  assert.equal(spawnSync('sh', ['-n', INSTALL]).status, 0);
  const text = fs.readFileSync(INSTALL, 'utf8');
  assert.doesNotMatch(text, /octomux/i, 'brand rule'); // engine-internal: brand-rule check
  assert.doesNotMatch(text, /\bsudo\b|apt-get install|brew install [a-z]+ *&&/, 'the installer never installs system packages by itself');
});

test('tools module: server list, claude arguments, list parsing', () => {
  assert.deepEqual(SERVERS.map((s) => [s.name, s.key ?? null]), [['tavily', 'TAVILY_API_KEY'], ['exa', 'EXA_API_KEY'], ['context7', null], ['playwright', null], ['obscura', null]]);
  // a local program (installed by `0to1 connect obscura`) registers by its path, not via npx
  assert.deepEqual(mcpAddArgs(SERVERS[4], { app: '/a', home: '/h' }), ['mcp', 'add', '--scope', 'user', 'obscura', '--', '/h/bin/obscura', 'mcp']);
  const args = mcpAddArgs(SERVERS[0], { app: '/opt/app', home: '/data/mc' });
  assert.deepEqual(args, ['mcp', 'add', '--scope', 'user', 'tavily', '-e', 'MC_HOME=/data/mc', '--', '/opt/app/cli/bin/0to1.mjs', 'with-tools', 'npx', '-y', 'tavily-mcp@0.2.22']);
  assert.deepEqual(mcpAddArgs(SERVERS[3], { app: '/a', home: '/h' }).slice(-5), ['npx', '-y', '@playwright/mcp@latest', '--headless', '--isolated']);
  assert.doesNotMatch(JSON.stringify(SERVERS.map((s) => mcpAddArgs(s, { app: '/a', home: '/h' }))), /API_KEY/, 'no key name or value on the command line');
  const listed = parseMcpList('Checking MCP server health...\n\nplaywright: /usr/bin/playwright-mcp --headless - ✓ Connected\ncontext7: https://mcp.context7.com/mcp (HTTP) - ✓ Connected\nplugin:foo:bar: npx x - ✗ Failed to connect\n');
  assert.deepEqual([...listed].sort(), ['context7', 'playwright', 'plugin:foo:bar']);
  assert.deepEqual([...parseMcpList('No MCP servers configured. Use `claude mcp add` to add a server.\n')], []);
  assert.deepEqual(eligible((k) => k === 'EXA_API_KEY').map((s) => s.name), ['exa', 'context7', 'playwright'], 'obscura only once installed');
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-tools-'));
  fs.mkdirSync(path.join(h, 'bin')); fs.writeFileSync(path.join(h, 'bin', 'obscura'), '#!/bin/sh\n', { mode: 0o755 });
  assert.ok(eligible(() => false, { home: h }).some((s) => s.name === 'obscura'));
});

test('tools setup: no consent (MC_REGISTER_MCP=0) → nothing is registered', () => {
  const sb = sandbox({ tools: true });
  const r = sb.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: sb.engine, MC_MODULES: 'tools', MC_REGISTER_MCP: '0', TAVILY_API_KEY: 'tvly-fake-test-0009' } });
  assert.equal(r.code, 0, r.all);
  assert.equal(sb.calls().filter((a) => a[0] === 'mcp').length, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(sb.home, 'state', 'tools-mcp.json'), 'utf8')).consent, false);
});
