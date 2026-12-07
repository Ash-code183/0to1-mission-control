import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../lib/paths.mjs';
import { loadConfig } from '../lib/config.mjs';
import { setSecret } from '../lib/secrets.mjs';
import { loadModules } from '../lib/manifest.mjs';
import { systemdUnit, launchdPlist, unitSpecs, renderSystemd, renderLaunchd, unitName } from '../commands/lib/units.mjs';
import { releaseUrl, renderEngineManifest, pluginRows, writeEngineManifest, engineStartArgs } from '../commands/lib/enginefile.mjs';
import { nodeOk, packageManager, installHint } from '../commands/lib/prereqs.mjs';
import { parseFlags } from '../commands/lib/args.mjs';
import { machineKind } from '../commands/lib/home.mjs';
import { tmp, REPO } from './helpers.mjs';

test('releaseUrl: os, arch, version and repo', () => {
  assert.equal(
    releaseUrl({ version: '0.1.0', platform: 'linux', arch: 'x64', repo: 'Ash-code183/0to1-mission-control' }),
    'https://github.com/Ash-code183/0to1-mission-control/releases/download/v0.1.0/mc-engine-linux-x64',
  );
  assert.equal(
    releaseUrl({ version: 'v2.3.4', platform: 'darwin', arch: 'arm64', repo: 'me/fork' }),
    'https://github.com/me/fork/releases/download/v2.3.4/mc-engine-darwin-arm64',
  );
  const old = process.env.MC_REPO;
  process.env.MC_REPO = 'env/repo';
  try { assert.match(releaseUrl({ version: '1.0.0', platform: 'linux', arch: 'arm64' }), /github\.com\/env\/repo\/releases\/download\/v1\.0\.0\/mc-engine-linux-arm64$/); } finally {
    if (old === undefined) delete process.env.MC_REPO; else process.env.MC_REPO = old;
  }
  assert.throws(() => releaseUrl({ version: '1.0.0', platform: 'win32', arch: 'x64' }), /not|no engine build/i);
  assert.throws(() => releaseUrl({ version: '1.0.0', platform: 'linux', arch: 'ia32' }));
});

test('engine plugin manifest text matches the engine format', () => {
  const rows = [
    { id: 'chat-keeper', dir: '/opt/app/modules/core/plugins/chat-keeper', version: '1.0.0', grants: [] },
    { id: 'jobs', dir: '/opt/app/modules/core/plugins/jobs', version: '1.0.0', grants: ['workflows.register', 'http.route'] },
  ];
  assert.equal(
    renderEngineManifest(rows),
    'plugins:\n' +
      '  - id: chat-keeper\n    name: /opt/app/modules/core/plugins/chat-keeper\n    version: 1.0.0\n' +
      '  - id: jobs\n    name: /opt/app/modules/core/plugins/jobs\n    version: 1.0.0\n    grants: [workflows.register, http.route]\n',
  );
  assert.equal(renderEngineManifest([]), 'plugins: []\n');
});

test('writeEngineManifest: absolute paths, missing plugin folders left out', () => {
  const root = tmp();
  const dir = path.join(root, 'modules', 'm');
  fs.mkdirSync(path.join(dir, 'plugin'), { recursive: true });
  const mods = [{ id: 'm', dir, plugins: [{ id: 'here', path: 'plugin', version: '2.0.0', grants: ['ui.panel'] }, { id: 'gone', path: 'nope' }] }];
  assert.equal(pluginRows(mods).length, 2);
  const p = paths(path.join(root, 'home'));
  const res = writeEngineManifest(p, mods);
  assert.deepEqual(res.written.map((r) => r.id), ['here']);
  assert.deepEqual(res.skipped.map((r) => r.id), ['gone']);
  assert.equal(fs.readFileSync(p.engineManifest, 'utf8'), `plugins:\n  - id: here\n    name: ${path.join(dir, 'plugin')}\n    version: 2.0.0\n    grants: [ui.panel]\n`);
});

test('engine start arguments carry port and bind and never open a browser', () => {
  assert.deepEqual(engineStartArgs({ server: { port: 7801, bind: '127.0.0.1' } }), ['start', '--no-open', '--port', '7801', '--bind', '127.0.0.1']);
});

test('systemdUnit: user unit and system unit', () => {
  const spec = {
    description: '0to1 Mission Control',
    exec: ['/h/bin/mc-engine', 'start', '--port', '7777'],
    pre: [['/usr/bin/node', '/app/cli/bin/0to1.mjs', 'start', '--prepare']],
    post: [['/usr/bin/node', '/app/cli/bin/0to1.mjs', 'start', '--link-roles']],
    cwd: '/home/u',
    env: { MC_HOME: '/h', PATH: '/h/bin:/usr/bin', ODD: 'a "b" 100%' },
    envFiles: ['/h/secrets/core.env'],
    logFile: '/h/logs/engine.log',
    user: 'u',
  };
  const user = systemdUnit(spec);
  assert.match(user, /^\[Unit\]\nDescription=0to1 Mission Control\n/);
  assert.match(user, /^ExecStartPre=\/usr\/bin\/node \/app\/cli\/bin\/0to1\.mjs start --prepare$/m);
  assert.match(user, /^ExecStart=\/h\/bin\/mc-engine start --port 7777$/m);
  assert.match(user, /^ExecStartPost=-\/usr\/bin\/node .* start --link-roles$/m);
  assert.match(user, /^EnvironmentFile=-\/h\/secrets\/core\.env$/m);
  assert.match(user, /^Environment="MC_HOME=\/h"$/m);
  assert.match(user, /^Environment="ODD=a \\"b\\" 100%%"$/m);
  assert.match(user, /^WorkingDirectory=\/home\/u$/m);
  assert.match(user, /^StandardOutput=append:\/h\/logs\/engine\.log$/m);
  assert.match(user, /^Restart=always$/m);
  assert.match(user, /^KillMode=process$/m);
  assert.match(user, /^WantedBy=default\.target$/m);
  assert.doesNotMatch(user, /^User=/m);
  const system = systemdUnit({ ...spec, system: true });
  assert.match(system, /^User=u$/m);
  assert.match(system, /^WantedBy=multi-user\.target$/m);
  assert.match(systemdUnit({ description: 'd', exec: ['/bin/x', 'a b', '$HOME'] }), /^ExecStart=\/bin\/x "a b" "\$\$HOME"$/m);
});

test('launchdPlist: arguments, env and escaping', () => {
  const text = launchdPlist({ label: 'space.0to1.engine', exec: ['/usr/bin/node', '/a&b/0to1.mjs', 'start', '--foreground'], cwd: '/Users/u', env: { MC_HOME: '/h' }, logFile: '/h/logs/engine.log' });
  assert.match(text, /<key>Label<\/key><string>space\.0to1\.engine<\/string>/);
  assert.match(text, /<string>\/a&amp;b\/0to1\.mjs<\/string>/);
  assert.match(text, /<key>MC_HOME<\/key><string>\/h<\/string>/);
  assert.match(text, /<key>KeepAlive<\/key><true\/>/);
  assert.match(text, /<key>StandardOutPath<\/key><string>\/h\/logs\/engine\.log<\/string>/);
  assert.ok(text.startsWith('<?xml version="1.0"'));
});

test('unitSpecs: one unit for the engine and one per module service; secret values never enter a unit', () => {
  const home = path.join(tmp(), 'home');
  const p = paths(home);
  setSecret('core', 'CLAUDE_CODE_OAUTH_TOKEN', 'fake-core-secret-value', p);
  setSecret('tools', 'TICK_KEY', 'fake-tools-secret-value', p);
  const cfg = loadConfig(p);
  cfg.server.port = 7801;
  const services = [{ id: 'crew-ticker', module: 'crew', name: 'ticker', cmd: '/usr/bin/node', args: ['svc.mjs'], cwd: '/app/modules/crew', envScopes: ['tools'] }];
  const specs = unitSpecs({ p, cfg, app: '/app', cli: '/app/cli/bin/0to1.mjs', node: '/usr/bin/node', services, user: 'u', basePath: '/usr/bin:/bin', home: '/home/u' });
  assert.deepEqual(specs.map((s) => s.id), ['engine', 'crew-ticker']);
  const units = renderSystemd(specs);
  assert.deepEqual(units.map((u) => u.file), ['0to1-engine.service', '0to1-crew-ticker.service']);
  const [engine, ticker] = units.map((u) => u.text);
  assert.match(engine, new RegExp(`^ExecStart=${home}/bin/mc-engine start --no-open --port 7801 --bind 127\\.0\\.0\\.1$`, 'm'));
  assert.match(engine, new RegExp(`^EnvironmentFile=-${home}/secrets/core\\.env$`, 'm'));
  assert.match(engine, new RegExp(`^Environment="MC_HOME=${home}"$`, 'm'));
  assert.match(engine, /^Environment="MC_APP=/m);
  assert.match(engine, new RegExp(`^Environment="PATH=${home}/bin:/usr/bin:/bin"$`, 'm'));
  assert.match(engine, /^Environment="MC_ENGINE_SKIP_HOME_INSTALL=1"$/m);
  assert.match(ticker, /^ExecStart=\/usr\/bin\/node svc\.mjs$/m);
  assert.match(ticker, /^WorkingDirectory=\/app\/modules\/crew$/m);
  assert.match(ticker, new RegExp(`^EnvironmentFile=-${home}/secrets/tools\\.env$`, 'm'));
  assert.match(ticker, /^After=0to1-engine\.service$/m);
  assert.doesNotMatch(ticker, /core\.env/);
  const plists = renderLaunchd(specs);
  assert.deepEqual(plists.map((u) => u.file), ['space.0to1.engine.plist', 'space.0to1.crew-ticker.plist']);
  assert.match(plists[1].text, /<string>--only<\/string>\s*<string>crew-ticker<\/string>/);
  for (const text of [...units.map((u) => u.text), ...plists.map((u) => u.text)]) {
    assert.doesNotMatch(text, /fake-core-secret-value|fake-tools-secret-value/);
    assert.doesNotMatch(text, /CLAUDE_CODE_OAUTH_TOKEN/);
  }
  assert.equal(unitName('engine'), '0to1-engine.service');
});

test('prereq helpers: node version, package manager, hints, machine kind, flags', () => {
  assert.equal(nodeOk('22.13.0'), true);
  assert.equal(nodeOk('22.12.9'), false);
  assert.equal(nodeOk('v24.0.1'), true);
  assert.equal(nodeOk('20.19.0'), false);
  assert.equal(packageManager('darwin'), 'brew');
  assert.equal(packageManager('linux', 'ID=ubuntu\nID_LIKE=debian\n'), 'apt');
  assert.equal(packageManager('linux', 'ID="amzn"\nID_LIKE="fedora"\n'), 'dnf');
  assert.equal(packageManager('linux', 'ID=void\n'), 'other');
  assert.equal(installHint('tmux', 'brew'), 'brew install tmux');
  assert.match(installHint('tmux', 'apt'), /apt-get install -y tmux/);
  assert.match(installHint('claude', 'apt'), /claude\.ai\/install\.sh/);
  assert.equal(machineKind({}, 'darwin'), 'laptop');
  assert.equal(machineKind({}, 'linux'), 'server');
  assert.equal(machineKind({ DISPLAY: ':0' }, 'linux'), 'laptop');
  assert.equal(machineKind({ MC_MACHINE: 'server' }, 'darwin'), 'server');
  assert.deepEqual(parseFlags(['a', '--out', 'x', '-f', '--n=5', '--', '--raw'], { bool: ['f'], str: ['out', 'n'], alias: { f: 'follow' } }), { flags: { out: 'x', follow: true, n: '5' }, rest: ['a', '--raw'] });
  assert.throws(() => parseFlags(['--zzz']));
});

test('the real module manifests are valid and core matches the contract', () => {
  const mods = loadModules(REPO);
  const core = mods.find((m) => m.id === 'core');
  assert.ok(core, 'modules/core exists');
  assert.equal(core.required, true);
  assert.equal(core.default, true);
  assert.equal(core.order, 0);
  assert.deepEqual(core.plugins.map((p) => [p.id, p.path, p.grants]), [
    ['chat-keeper', 'plugins/chat-keeper', []],
    ['chat-rename', 'plugins/model-catalog', ['http.route']], // id fixed by the dashboard UI
    ['jobs', 'plugins/jobs', ['workflows.register', 'records.define', 'records.write', 'ui.panel', 'http.route']],
  ]);
  assert.deepEqual(core.requires.bins.map((b) => b.name), ['tmux', 'git', 'claude']);
  const tools = mods.find((m) => m.id === 'tools');
  assert.ok(tools && tools.default === true && !tools.required);
  assert.deepEqual(tools.requires.secrets.map((s) => [s.name, s.scope, !!s.required]), [['TAVILY_API_KEY', 'tools', false], ['EXA_API_KEY', 'tools', false]]);
  for (const m of [core, tools]) for (const f of [m.setup, m.doctor]) assert.ok(fs.existsSync(path.join(m.dir, f)), `${m.id}/${f}`);
});
