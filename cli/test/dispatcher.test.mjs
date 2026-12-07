import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox } from './helpers.mjs';

test('help lists built-in and module commands; version prints the package version', () => {
  const sb = sandbox();
  fs.mkdirSync(sb.home, { recursive: true });
  fs.writeFileSync(path.join(sb.home, 'config.json'), JSON.stringify({ modules: { enabled: ['crew'] } }));
  const help = sb.run(['help']);
  assert.equal(help.code, 0);
  for (const name of ['setup', 'doctor', 'start', 'stop', 'restart', 'status', 'logs', 'open', 'attach', 'service', 'config', 'secret', 'with-tools', 'update', 'backup', 'restore', 'uninstall']) {
    assert.match(help.out, new RegExp(`^  ${name}\\s`, 'm'), `help lists ${name}`);
  }
  assert.match(help.out, /hello\s+Say hello/);
  assert.doesNotMatch(help.all, /octomux/i, 'brand rule: no upstream name in help'); // engine-internal: brand-rule check
  assert.equal(sb.run([]).code, 0);
  const v = sb.run(['version']);
  assert.equal(v.out.trim(), JSON.parse(fs.readFileSync(path.join(sb.app, 'package.json'), 'utf8')).version);
  assert.equal(sb.run(['--version']).out.trim(), v.out.trim());
});

test('<cmd> --help prints usage and does not run the command', () => {
  const sb = sandbox();
  const r = sb.run(['setup', '--help']);
  assert.equal(r.code, 0);
  assert.match(r.out, /Usage: 0to1 setup/);
  assert.match(r.out, /MC_ENGINE_BIN/);
  assert.equal(fs.existsSync(sb.home), false, 'setup --help creates nothing');
  assert.match(sb.run(['help', 'secret']).out, /Usage: 0to1 secret set/);
});

test('module command runs and its return value is the exit code', () => {
  const sb = sandbox();
  fs.mkdirSync(sb.home, { recursive: true });
  fs.writeFileSync(path.join(sb.home, 'config.json'), JSON.stringify({ modules: { enabled: ['crew'] } }));
  const r = sb.run(['hello', '5', 'x']);
  assert.equal(r.code, 5);
  assert.match(r.out, new RegExp(`hello from ${sb.home} 5,x`));
  // the same command while the module is off → not ours → goes to the engine (not installed → 127)
  fs.writeFileSync(path.join(sb.home, 'config.json'), JSON.stringify({ modules: { enabled: [] } }));
  assert.equal(sb.run(['hello']).code, 127);
});

test('unknown command passes through to the engine with args, env and exit code', () => {
  const sb = sandbox();
  const env = { MC_ENGINE_BIN: sb.engine };
  const ok = sb.run(['task', 'list', '--json'], { env });
  assert.equal(ok.code, 0);
  assert.equal(ok.out.trim(), `ENGINE:task list --json:home=${sb.home}`);
  const bad = sb.run(['fail', 'now'], { env });
  assert.equal(bad.code, 7);
  assert.match(bad.err, /ENGINE-FAIL/);
  const none = sb.run(['task', 'list']);
  assert.equal(none.code, 127);
  assert.match(none.err, /engine is not installed/);
});

test('a built-in error gives exit code 1 and a short message', () => {
  const sb = sandbox();
  const r = sb.run(['config', 'set', 'a.b', '1', '--nope']);
  assert.equal(r.code, 1);
  assert.match(r.err, /unknown option --nope/);
  assert.equal(sb.run(['config', 'bogus']).code, 2);
});

test('config get|set|list with dotted keys and typed values', () => {
  const sb = sandbox();
  assert.equal(sb.run(['config', 'set', 'server.port', '7801']).code, 0);
  assert.equal(sb.run(['config', 'get', 'server.port']).out.trim(), '7801');
  assert.equal(JSON.parse(fs.readFileSync(path.join(sb.home, 'config.json'), 'utf8')).server.port, 7801);
  sb.run(['config', 'set', 'memory.shared', 'false']);
  assert.equal(JSON.parse(sb.run(['config', 'list', '--json']).out).memory.shared, false);
  assert.match(sb.run(['config', 'list']).out, /^server\.bind = "127\.0\.0\.1"$/m);
  assert.equal(sb.run(['config', 'get', 'no.such']).code, 1);
  const open = sb.run(['config', 'set', 'server.bind', '0.0.0.0']);
  assert.match(open.out, /WARNING: bind 0\.0\.0\.0/);
  assert.equal(sb.run(['config', 'set', 'x.apiKey', 'abc']).code, 2, 'secrets are refused in config');
});

test('secret set reads stdin, never argv; list hides values; rm; check', () => {
  const sb = sandbox();
  fs.mkdirSync(sb.home, { recursive: true });
  fs.writeFileSync(path.join(sb.home, 'config.json'), JSON.stringify({ modules: { enabled: ['needy'] } }));
  const value = 'fake-test-value-1234';
  const set = sb.run(['secret', 'set', 'NEEDY_TOKEN'], { input: `${value}\n` });
  assert.equal(set.code, 0, set.all);
  assert.doesNotMatch(set.all, new RegExp(value));
  assert.match(set.out, /scope tools/, 'scope comes from the module manifest');
  const file = path.join(sb.home, 'secrets', 'tools.env');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.match(fs.readFileSync(file, 'utf8'), new RegExp(`^NEEDY_TOKEN=${value}$`, 'm'));

  assert.equal(sb.run(['secret', 'set', 'OTHER_KEY', 'tools', 'the-value']).code, 2, 'value on argv is refused');
  assert.equal(sb.run(['secret', 'set', 'OTHER_KEY', 'the-value']).code, 2);
  assert.equal(sb.run(['secret', 'set', 'EMPTY_ONE'], { input: '' }).code, 2);

  const list = sb.run(['secret', 'list']);
  assert.match(list.out, /NEEDY_TOKEN\s+tools/);
  assert.doesNotMatch(list.out, /1234/);
  const masked = sb.run(['secret', 'list', '--show-masked']);
  assert.match(masked.out, /NEEDY_TOKEN\s+tools\s+\*\*\*\*1234/);
  assert.doesNotMatch(masked.out, new RegExp(value));

  assert.equal(sb.run(['secret', 'check']).code, 0);
  assert.equal(sb.run(['secret', 'rm', 'NEEDY_TOKEN']).code, 0);
  const check = sb.run(['secret', 'check']);
  assert.equal(check.code, 1);
  assert.match(check.all, /NEEDY_TOKEN is missing/);
  assert.equal(sb.run(['secret', 'rm', 'NEEDY_TOKEN']).code, 1);
});

test('with-tools loads tools and models secrets for one child and returns its exit code', () => {
  const sb = sandbox({ modules: 'none' });
  sb.run(['secret', 'set', 'FAKE_TOOL_KEY', 'tools'], { input: 'tool-fake\n' });
  sb.run(['secret', 'set', 'FAKE_MODEL_KEY', 'models'], { input: 'model-fake\n' });
  sb.run(['secret', 'set', 'FAKE_CORE_KEY', 'core'], { input: 'core-fake\n' });
  const r = sb.run(['with-tools', 'sh', '-c', 'echo "$FAKE_TOOL_KEY|$FAKE_MODEL_KEY|$FAKE_CORE_KEY|$1"; exit 4', 'x', '--help']);
  assert.equal(r.code, 4);
  assert.equal(r.out.trim(), 'tool-fake|model-fake||--help', 'core secrets are not loaded; --help goes to the child');
  assert.equal(sb.run(['with-tools', 'no-such-program-xyz']).code, 127);
  assert.equal(sb.run(['with-tools']).code, 2);
});
