// End-to-end: `0to1 setup --yes` against a throwaway home, then the commands that build on it.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox, snapshot, REAL_HOME } from './helpers.mjs';

const realMcHome = path.join(REAL_HOME, '.0to1');
let realBefore;
before(() => { realBefore = snapshot(realMcHome); });

const read = (f) => fs.readFileSync(f, 'utf8');
const readJson = (f) => JSON.parse(read(f));
const mode = (f) => fs.statSync(f).mode & 0o777;

const SETUP_ENV = (sb) => ({
  MC_ENGINE_BIN: sb.engine,
  MC_OWNER_NAME: 'Test Owner',
  MC_TIMEZONE: 'Europe/Berlin',
  MC_PORT: '7811',
  CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-fake-test-token-0001', // scrub-allow: fake test value
  TAVILY_API_KEY: 'tvly-fake-test-0002', // scrub-allow: fake test value
  MC_CFG_LAPTOP_HOST: 'my-laptop',
  MC_CFG_CREW_SIZE: '4',
});

test('setup --yes: full run, then idempotent re-run, doctor, update, backup/restore, uninstall', async (t) => {
  const sb = sandbox({ tools: true });
  fs.mkdirSync(path.join(sb.userHome, '.claude', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(sb.userHome, '.claude', 'agents', 'reviewer.md'), 'my own reviewer'); // must survive
  fs.writeFileSync(path.join(sb.claudeState, 'mcp.list'), 'context7: https://example.invalid/mcp (HTTP) - ✓ Connected\n'); // already registered

  const first = sb.run(['setup', '--yes'], { env: SETUP_ENV(sb) });
  const p = (...parts) => path.join(sb.home, ...parts);

  await t.test('exit code 0 and no secret value in the output', () => {
    assert.equal(first.code, 0, first.all);
    assert.doesNotMatch(first.all, /sk-ant-fake-test-token-0001|tvly-fake-test-0002/); // scrub-allow: fake test value
    assert.doesNotMatch(first.all, /octomux/i, 'brand rule'); // engine-internal: brand-rule check
    assert.match(first.out, /Next steps/);
    assert.match(first.out, /0to1 start/);
    assert.match(first.out, /http:\/\/127\.0\.0\.1:7811/);
  });

  await t.test('home folders and modes', () => {
    for (const d of ['engine', 'bin', 'handoffs', 'memory', 'private', 'backups', 'logs', 'run', 'state', 'secrets']) assert.ok(fs.statSync(p(d)).isDirectory(), d);
    assert.equal(mode(p('secrets')), 0o700);
    assert.equal(mode(p('run', 'tmux')), 0o700);
    for (const s of ['core', 'models', 'tools']) assert.equal(mode(p('secrets', `${s}.env`)), 0o600);
  });

  await t.test('config: env values, module choice, module settings', () => {
    const cfg = readJson(p('config.json'));
    assert.equal(cfg.owner.name, 'Test Owner');
    assert.equal(cfg.owner.timezone, 'Europe/Berlin');
    assert.equal(cfg.server.bind, '127.0.0.1');
    assert.equal(cfg.server.port, 7811);
    assert.equal(cfg.laptop.host, 'my-laptop');
    assert.equal(cfg.crew.size, 4);
    // default-on modules are on; "extra" (default off) is off; "needy" lost its required secret → off; "leaner" needs needy → off
    assert.deepEqual(cfg.modules.enabled, ['core', 'crew', 'tools']);
    assert.match(first.out, /Module "needy" is now OFF: secret NEEDY_TOKEN is required/);
    assert.match(first.out, /Module "leaner" is now OFF: it needs module needy/);
  });

  await t.test('secrets land in the declared scope', () => {
    assert.match(read(p('secrets', 'core.env')), /^CLAUDE_CODE_OAUTH_TOKEN=sk-ant-fake-test-token-0001$/m); // scrub-allow: fake test value
    assert.match(read(p('secrets', 'tools.env')), /^TAVILY_API_KEY=tvly-fake-test-0002$/m); // scrub-allow: fake test value
    assert.doesNotMatch(read(p('secrets', 'tools.env')), /EXA_API_KEY|CREW_OPTIONAL_KEY/);
    assert.doesNotMatch(read(p('config.json')), /sk-ant|tvly-/);
  });

  await t.test('engine binary copied and executable', () => {
    assert.equal(mode(p('bin', 'mc-engine')), 0o755);
    assert.equal(read(p('bin', 'mc-engine')), read(sb.engine));
    assert.equal(sb.run(['task', 'list']).out.trim(), `ENGINE:task list:home=${sb.home}`, 'passthrough uses the installed engine');
  });

  await t.test('engine plugin manifest lists existing plugins with absolute paths', () => {
    const core = path.join(sb.app, 'modules', 'core', 'plugins');
    assert.equal(read(p('engine', 'octomux.yml')), // engine-internal file name
      `plugins:\n  - id: chat-keeper\n    name: ${core}/chat-keeper\n    version: 1.0.0\n  - id: jobs\n    name: ${core}/jobs\n    version: 1.2.0\n    grants: [workflows.register, http.route]\n`);
    assert.match(first.out, /Plugin "ghost" \(module core\) left out: folder missing/);
  });

  await t.test('Claude links: created in the sandbox HOME, user file kept, all recorded', () => {
    const c = (...parts) => path.join(sb.userHome, '.claude', ...parts);
    const crew = path.join(sb.app, 'modules', 'crew');
    assert.equal(fs.readlinkSync(c('agents', 'designer.md')), path.join(crew, 'agents', 'designer.md'));
    assert.equal(fs.readlinkSync(c('skills', 'planning')), path.join(crew, 'skills', 'planning'));
    // rules are managed copies (a symlink outside ~/.claude makes Claude stop at an import prompt)
    assert.ok(fs.lstatSync(c('rules', 'house.md')).isFile());
    assert.ok(read(c('rules', 'house.md')).includes(read(path.join(crew, 'rules', 'house.md'))));
    assert.equal(read(c('agents', 'reviewer.md')), 'my own reviewer');
    assert.ok(!fs.lstatSync(c('agents', 'reviewer.md')).isSymbolicLink());
    const rec = readJson(p('state', 'links.json')).links;
    assert.deepEqual(rec.map((l) => path.basename(l.link)).sort(), ['designer.md', 'house.md', 'planning']);
    assert.match(first.out, /Not linked: .*reviewer\.md/);
  });

  await t.test('module setup hooks ran; tools registered keyless servers and servers with a key, skipped duplicates', () => {
    assert.equal(read(p('state', 'crew-setup.count')), '1');
    const adds = sb.calls().filter((a) => a[0] === 'mcp' && a[1] === 'add');
    assert.deepEqual(adds.map((a) => a[4]).sort(), ['playwright', 'tavily'], 'exa has no key; context7 was already registered');
    const tavily = adds.find((a) => a[4] === 'tavily');
    assert.deepEqual(tavily.slice(0, 4), ['mcp', 'add', '--scope', 'user']);
    assert.deepEqual(tavily.slice(tavily.indexOf('--') + 1), [sb.cli, 'with-tools', 'npx', '-y', 'tavily-mcp@0.2.22']);
    assert.ok(tavily.includes(`MC_HOME=${sb.home}`));
    assert.doesNotMatch(JSON.stringify(sb.calls()), /tvly-fake-test-0002/, 'the key never reaches the claude command line'); // scrub-allow: fake test value
    const listAt = sb.calls().findIndex((a) => a[0] === 'mcp' && a[1] === 'list');
    const addAt = sb.calls().findIndex((a) => a[0] === 'mcp' && a[1] === 'add');
    assert.ok(listAt >= 0 && listAt < addAt, 'it lists before it adds');
    assert.deepEqual(readJson(p('state', 'tools-mcp.json')).registered.sort(), ['playwright', 'tavily']);
  });

  await t.test('no boot service without MC_INSTALL_SERVICE=1', () => {
    assert.equal(fs.existsSync(path.join(sb.userHome, '.config', 'systemd')), false);
    assert.equal(fs.existsSync(p('services')), false);
  });

  await t.test('re-run asks nothing new, changes nothing, registers nothing twice', () => {
    const cfgBefore = read(p('config.json'));
    const secretsBefore = read(p('secrets', 'tools.env')) + read(p('secrets', 'core.env'));
    const linksBefore = read(p('state', 'links.json'));
    const again = sb.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: sb.engine } }); // no values in env this time
    assert.equal(again.code, 0, again.all);
    assert.equal(read(p('config.json')), cfgBefore);
    assert.equal(read(p('secrets', 'tools.env')) + read(p('secrets', 'core.env')), secretsBefore);
    assert.equal(read(p('state', 'links.json')), linksBefore);
    assert.match(again.out, /A Claude token is stored/);
    assert.equal(sb.calls().filter((a) => a[0] === 'mcp' && a[1] === 'add').length, 2);
    assert.equal(read(p('state', 'crew-setup.count')), '2', 'hooks are idempotent and run each time');
  });

  await t.test('a new key on a later run turns on what was waiting for it', () => {
    const r = sb.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: sb.engine, EXA_API_KEY: 'exa-fake-test-0003', NEEDY_TOKEN: 'needy-fake-0004', MC_MODULES: 'crew,tools,needy,leaner' } });
    assert.equal(r.code, 0, r.all);
    assert.deepEqual(readJson(p('config.json')).modules.enabled, ['core', 'crew', 'tools', 'needy', 'leaner']);
    assert.deepEqual(sb.calls().filter((a) => a[0] === 'mcp' && a[1] === 'add').map((a) => a[4]).sort(), ['exa', 'playwright', 'tavily']);
  });

  await t.test('doctor --json shape and exit code', () => {
    const r = sb.run(['doctor', '--json']);
    assert.equal(r.code, 0, r.all);
    const rep = JSON.parse(r.out);
    assert.deepEqual(Object.keys(rep).sort(), ['checks', 'failed', 'ok', 'warnings']);
    assert.equal(rep.ok, true);
    assert.equal(rep.failed, 0);
    for (const c of rep.checks) {
      assert.equal(typeof c.name, 'string');
      assert.equal(typeof c.ok, 'boolean');
      assert.equal(typeof c.warn, 'boolean');
      assert.equal(typeof c.detail, 'string');
    }
    const names = rep.checks.map((c) => c.name);
    for (const n of ['node >= 22.13', 'git', 'tmux', 'claude CLI', 'home folder', 'private file modes', 'engine binary', 'config', 'network bind', 'engine reachable', 'disk space', 'crew: crew check', 'needy: secret NEEDY_TOKEN', 'core: needs tmux', 'tools: MCP servers']) {
      assert.ok(names.includes(n), `doctor has check "${n}" (has: ${names.join(' | ')})`);
    }
    assert.match(rep.checks.find((c) => c.name === 'engine reachable').detail, /not running/);
    const text = sb.run(['doctor']);
    assert.equal(text.code, 0);
    assert.match(text.out, /All checks passed/);
  });

  await t.test('doctor fails (exit 1) on wrong modes, a missing required secret and a missing engine; warns on bind 0.0.0.0', () => {
    fs.chmodSync(p('secrets', 'core.env'), 0o644);
    sb.run(['secret', 'rm', 'NEEDY_TOKEN']);
    sb.run(['config', 'set', 'server.bind', '0.0.0.0']);
    fs.renameSync(p('bin', 'mc-engine'), p('bin', 'mc-engine.off'));
    const r = sb.run(['doctor', '--json']);
    assert.equal(r.code, 1);
    const rep = JSON.parse(r.out);
    const by = Object.fromEntries(rep.checks.map((c) => [c.name, c]));
    assert.equal(rep.ok, false);
    assert.equal(rep.failed, 3);
    assert.equal(by['private file modes'].ok, false);
    assert.match(by['private file modes'].fix, /chmod/);
    assert.equal(by['needy: secret NEEDY_TOKEN'].ok, false);
    assert.match(by['needy: secret NEEDY_TOKEN'].fix, /0to1 secret set NEEDY_TOKEN/);
    assert.equal(by['engine binary'].ok, false);
    assert.equal(by['network bind'].ok, true);
    assert.equal(by['network bind'].warn, true);
    fs.chmodSync(p('secrets', 'core.env'), 0o600);
    fs.renameSync(p('bin', 'mc-engine.off'), p('bin', 'mc-engine'));
    sb.run(['config', 'set', 'server.bind', '127.0.0.1']);
    sb.run(['secret', 'set', 'NEEDY_TOKEN'], { input: 'needy-fake-0004\n' });
    assert.equal(sb.run(['doctor']).code, 0);
  });

  await t.test('update --no-pull refreshes engine, plugin list and links; config and secrets untouched', () => {
    const cfgBefore = read(p('config.json'));
    const secretsBefore = read(p('secrets', 'tools.env'));
    fs.rmSync(p('engine', 'octomux.yml')); // engine-internal file name
    fs.unlinkSync(path.join(sb.userHome, '.claude', 'rules', 'house.md'));
    fs.writeFileSync(path.join(sb.root, 'engine-v2'), '#!/bin/sh\necho v2\n', { mode: 0o755 });
    const r = sb.run(['update', '--no-pull', '--engine-bin', path.join(sb.root, 'engine-v2')]);
    assert.equal(r.code, 0, r.all);
    assert.equal(read(p('bin', 'mc-engine')), '#!/bin/sh\necho v2\n');
    assert.ok(fs.existsSync(p('engine', 'octomux.yml'))); // engine-internal file name
    assert.ok(fs.lstatSync(path.join(sb.userHome, '.claude', 'rules', 'house.md')).isFile(), 'update re-creates the managed rule copy');
    assert.equal(read(p('config.json')), cfgBefore);
    assert.equal(read(p('secrets', 'tools.env')), secretsBefore);
    const plain = sb.run(['update', '--skip-engine']);
    assert.equal(plain.code, 0, plain.all);
    assert.match(plain.out, /curl -fsSL https:\/\/0to1\.space\/install\.sh \| bash/, 'not a git checkout → prints the reinstall command');
  });

  await t.test('backup → change → restore round trip', () => {
    fs.mkdirSync(p('engine', 'data', 'run'), { recursive: true });
    fs.writeFileSync(p('engine', 'data', 'app.db'), 'DB-V1');
    fs.writeFileSync(p('engine', 'data', 'app.db-wal'), 'WAL-V1');
    fs.writeFileSync(p('memory', 'note.md'), 'memory v1');
    fs.writeFileSync(p('handoffs', '2026-01-01-topic.txt'), 'handoff v1');
    const b = sb.run(['backup']);
    assert.equal(b.code, 0, b.all);
    const files = fs.readdirSync(p('backups')).filter((n) => n.endsWith('.tar.gz'));
    assert.equal(files.length, 1);
    const archive = p('backups', files[0]);
    assert.equal(mode(archive), 0o600);
    const listing = sb.run(['with-tools', 'tar', '-tzf', archive]).out;
    assert.match(listing, /config\.json/);
    assert.match(listing, /engine\/data\/app\.db/);
    assert.match(listing, /memory\/note\.md/);
    assert.match(listing, /state\/links\.json/);
    assert.doesNotMatch(listing, /secrets\//, 'no secrets without --include-secrets');

    const outDir = path.join(sb.root, 'elsewhere');
    const withSecrets = sb.run(['backup', '--out', outDir, '--include-secrets']);
    assert.equal(withSecrets.code, 0, withSecrets.all);
    const secretArchive = path.join(outDir, fs.readdirSync(outDir)[0]);
    assert.equal(mode(secretArchive), 0o600);
    assert.match(sb.run(['with-tools', 'tar', '-tzf', secretArchive]).out, /secrets\/core\.env/);

    // change everything
    sb.run(['config', 'set', 'owner.name', 'Changed']);
    fs.writeFileSync(p('engine', 'data', 'app.db'), 'DB-V2');
    fs.writeFileSync(p('memory', 'note.md'), 'memory v2');
    fs.writeFileSync(p('memory', 'new.md'), 'made after the backup');
    fs.rmSync(p('handoffs', '2026-01-01-topic.txt'));
    sb.run(['secret', 'rm', 'TAVILY_API_KEY']);

    assert.equal(sb.run(['restore', archive]).code, 1, 'no --yes and no terminal → nothing changes');
    assert.equal(read(p('memory', 'note.md')), 'memory v2');
    const r = sb.run(['restore', archive, '--yes']);
    assert.equal(r.code, 0, r.all);
    assert.equal(readJson(p('config.json')).owner.name, 'Test Owner');
    assert.equal(read(p('engine', 'data', 'app.db')), 'DB-V1');
    assert.equal(read(p('engine', 'data', 'app.db-wal')), 'WAL-V1');
    assert.equal(read(p('memory', 'note.md')), 'memory v1');
    assert.equal(fs.existsSync(p('memory', 'new.md')), false);
    assert.equal(read(p('handoffs', '2026-01-01-topic.txt')), 'handoff v1');
    assert.doesNotMatch(read(p('secrets', 'tools.env')), /TAVILY_API_KEY/, 'a backup without secrets leaves secrets as they are');
    const aside = fs.readdirSync(p('backups')).find((n) => n.startsWith('pre-restore-'));
    assert.equal(read(p('backups', aside, 'memory', 'new.md')), 'made after the backup');

    const r2 = sb.run(['restore', secretArchive, '--yes']);
    assert.equal(r2.code, 0, r2.all);
    assert.match(read(p('secrets', 'tools.env')), /^TAVILY_API_KEY=tvly-fake-test-0002$/m); // scrub-allow: fake test value
    assert.equal(mode(p('secrets', 'tools.env')), 0o600);
    assert.equal(mode(p('secrets')), 0o700);
    assert.equal(sb.run(['restore', path.join(sb.root, 'nope.tar.gz'), '--yes']).code, 1);
  });

  await t.test('backup keeps the newest 7', () => {
    for (let i = 1; i <= 9; i++) fs.writeFileSync(p('backups', `0to1-backup-2020010${i}-000000.tar.gz`), 'old');
    assert.equal(sb.run(['backup']).code, 0);
    const left = fs.readdirSync(p('backups')).filter((n) => /^0to1-backup-.*\.tar\.gz$/.test(n)).sort();
    assert.equal(left.length, 7);
    assert.ok(!left.includes('0to1-backup-20200101-000000.tar.gz'));
    assert.ok(left.at(-1) > '0to1-backup-2025', 'the new one stays');
  });

  await t.test('uninstall removes our links and MCP servers, keeps data and the user file; --purge deletes the home', () => {
    assert.equal(sb.run(['uninstall']).code, 2, 'needs --yes without a terminal');
    const r = sb.run(['uninstall', '--yes']);
    assert.equal(r.code, 0, r.all);
    const c = (...parts) => path.join(sb.userHome, '.claude', ...parts);
    assert.equal(fs.existsSync(c('agents', 'designer.md')), false);
    assert.equal(fs.existsSync(c('skills', 'planning')), false);
    assert.equal(read(c('agents', 'reviewer.md')), 'my own reviewer');
    assert.deepEqual(readJson(p('state', 'links.json')).links, []);
    assert.deepEqual(sb.calls().filter((a) => a[1] === 'remove').map((a) => a[4]).sort(), ['exa', 'playwright', 'tavily']);
    assert.ok(fs.existsSync(p('config.json')), 'data stays');
    const purge = sb.run(['uninstall', '--purge', '--yes']);
    assert.equal(purge.code, 0, purge.all);
    assert.equal(fs.existsSync(sb.home), false);
    assert.ok(fs.existsSync(sb.app), 'the app folder is outside the home here and stays');
  });

  await t.test('the real home was not touched', () => {
    assert.equal(snapshot(realMcHome), realBefore, 'real ~/.0to1 is unchanged');
    for (const f of ['agents/designer.md', 'skills/planning', 'rules/house.md']) {
      let target = null;
      try { target = fs.readlinkSync(path.join(REAL_HOME, '.claude', f)); } catch { /* not a link or absent: fine */ }
      assert.ok(!target || !target.startsWith(sb.root), `real ~/.claude/${f} does not point into the sandbox`);
    }
  });
});

test('setup --yes fails with a clear message when a required program is missing', () => {
  const sb = sandbox();
  fs.rmSync(path.join(sb.fakeBin, 'claude'));
  const r = sb.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: sb.engine, PATH: `${sb.fakeBin}:${path.dirname(process.execPath)}:/usr/bin:/bin` } });
  // a real claude may exist in /usr/bin on some machines; only assert when it does not
  if (!/claude CLI: not found/.test(r.all)) return;
  assert.equal(r.code, 1);
  assert.match(r.all, /Missing: claude CLI/);
  assert.match(r.all, /claude\.ai\/install\.sh/);
  assert.equal(fs.existsSync(path.join(sb.home, 'config.json')), false, 'nothing is configured before the programs are there');
});

test('setup --yes: bind 0.0.0.0 gets a loud warning; a bad port is refused; MC_LINK_CLAUDE=0 makes no links', () => {
  const sb = sandbox();
  const r = sb.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: sb.engine, MC_BIND: '0.0.0.0', MC_LINK_CLAUDE: '0', MC_MODULES: 'crew' } });
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /WARNING: bind 0\.0\.0\.0 opens the dashboard to every network/);
  assert.equal(fs.existsSync(path.join(sb.userHome, '.claude')), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(sb.home, 'config.json'), 'utf8')).modules.enabled, ['core', 'crew']);
  assert.match(r.out, /Claude is not connected yet/);
  const bad = sandbox();
  const b = bad.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: bad.engine, MC_PORT: 'abc' } });
  assert.equal(b.code, 1);
  assert.match(b.err, /Dashboard port: use a number from 1 to 65535/);
});

test('setup --yes without an engine source reports the download problem and exits 1 (no network in tests: bad repo host)', () => {
  const sb = sandbox();
  const r = sb.run(['setup', '--yes', '--skip-engine'], { env: { MC_MODULES: 'crew' } });
  assert.equal(r.code, 1, 'doctor fails: no engine binary');
  assert.match(r.all, /engine binary/);
  assert.match(r.out, /Fix the items above/);
});
