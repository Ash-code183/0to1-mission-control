// start / status / logs / stop with a fake engine on a free port. The real engine is never started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox, freePort } from './helpers.mjs';

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('start → status → logs → restart → stop', async (t) => {
  const sb = sandbox();
  const port = await freePort();
  const p = (...parts) => path.join(sb.home, ...parts);
  const setup = sb.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: sb.engine, MC_PORT: String(port), MC_MODULES: 'crew', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-fake-core-0001', CREW_OPTIONAL_KEY: 'crew-fake-tools-0002' } });
  assert.equal(setup.code, 0, setup.all);
  t.after(() => { sb.run(['stop']); });

  assert.equal(sb.run(['status']).code, 1, 'stopped → exit code 1');
  fs.rmSync(p('engine', 'octomux.yml')); // engine-internal: start writes it again
  fs.rmSync(p('run', 'tmux'), { recursive: true });

  const start = sb.run(['start'], { env: { MC_START_TIMEOUT: '20' } });
  assert.equal(start.code, 0, start.all);
  assert.match(start.out, new RegExp(`Mission Control is running: http://127\\.0\\.0\\.1:${port}`));
  assert.doesNotMatch(start.all, /octomux/i, 'brand rule'); // engine-internal: brand-rule check

  const pidInfo = readJson(p('run', 'engine.pid'));
  assert.ok(alive(pidInfo.pid));
  assert.equal(fs.statSync(p('run', 'tmux')).mode & 0o777, 0o700);
  const res = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(res.status, 200);

  // the engine got its start arguments, its env, the core secret and the plugin manifest before it started
  const seen = readJson(p('engine', 'start-env.json'));
  assert.deepEqual(seen.args, ['start', '--no-open', '--port', String(port), '--bind', '127.0.0.1']);
  assert.equal(seen.MC_HOME, sb.home);
  assert.equal(seen.MC_APP, sb.app);
  assert.equal(seen.SKIP_HOME, '1', 'the engine must never write into ~/.claude/skills');
  assert.match(seen.ENGINE_URL, /^http:\/\/127\.0\.0\.1:\d+$/, 'engine CLI points at our port');
  assert.equal(seen.hasToken, true);
  assert.equal(seen.manifest, true);

  // roles linked into the unpacked runtime
  const role = p('engine', 'runtime', '9.9.9', 'plugin', 'agents', 'designer.md');
  assert.equal(fs.readlinkSync(role), path.join(sb.app, 'modules', 'crew', 'agents', 'designer.md'));

  // module service: started, pid file, only its secret scope
  const svcPid = readJson(p('run', 'crew-ticker.pid')).pid;
  assert.ok(alive(svcPid));
  for (let i = 0; i < 50 && !fs.existsSync(p('state', 'ticker.json')); i++) await new Promise((r) => setTimeout(r, 100));
  const ticker = readJson(p('state', 'ticker.json'));
  assert.equal(ticker.key, 'crew-fake-tools-0002', 'tools scope reaches the service');
  assert.equal(ticker.core, null, 'core scope does not');
  assert.equal(ticker.app, sb.app);

  const status = sb.run(['status', '--json']);
  assert.equal(status.code, 0);
  const st = JSON.parse(status.out);
  assert.equal(st.running, true);
  assert.equal(st.engine.pid, pidInfo.pid);
  assert.equal(st.engine.reachable, true);
  assert.equal(st.engine.url, `http://127.0.0.1:${port}`);
  assert.equal(typeof st.engine.uptime, 'string');
  assert.deepEqual(st.services.map((s) => [s.id, s.running, s.pid]), [['crew-ticker', true, svcPid]]);
  assert.match(sb.run(['status']).out, /engine\s+running\s+\d+/);

  const doctor = JSON.parse(sb.run(['doctor', '--json']).out);
  assert.match(doctor.checks.find((c) => c.name === 'engine reachable').detail, /answered HTTP 200/);

  assert.match(sb.run(['logs']).out, /fake engine up on/);
  assert.match(sb.run(['logs', 'ticker', '-n', '5']).out, /ticker up/);
  assert.equal(sb.run(['logs', 'nope']).code, 1);
  assert.equal(sb.run(['open']).out.split('\n')[0], `http://127.0.0.1:${port}`);

  const again = sb.run(['start']);
  assert.equal(again.code, 0);
  assert.match(again.out, /already running/);
  assert.equal(readJson(p('run', 'engine.pid')).pid, pidInfo.pid, 'start twice keeps one engine');

  assert.equal(sb.run(['restore', path.join(sb.root, 'x.tar.gz')]).code, 1);
  fs.writeFileSync(path.join(sb.root, 'x.tar.gz'), 'x');
  const refuse = sb.run(['restore', path.join(sb.root, 'x.tar.gz'), '--yes']);
  assert.equal(refuse.code, 1);
  assert.match(refuse.err, /Mission Control is running\. Stop it first/);

  const restart = sb.run(['restart'], { env: { MC_START_TIMEOUT: '20' } });
  assert.equal(restart.code, 0, restart.all);
  const newPid = readJson(p('run', 'engine.pid')).pid;
  assert.notEqual(newPid, pidInfo.pid);
  assert.equal(alive(pidInfo.pid), false);

  const stop = sb.run(['stop']);
  assert.equal(stop.code, 0);
  assert.equal(alive(newPid), false);
  assert.equal(fs.existsSync(p('run', 'engine.pid')), false);
  assert.equal(fs.existsSync(p('run', 'crew-ticker.pid')), false);
  assert.equal(sb.run(['status']).code, 1);
  assert.match(sb.run(['stop']).out, /not running/);
});

test('start fails cleanly: engine exits at once, port in use, engine missing', async () => {
  const sb = sandbox();
  const port = await freePort();
  fs.writeFileSync(path.join(sb.root, 'dying-engine'), '#!/bin/sh\necho "boom" >&2\nexit 3\n', { mode: 0o755 });
  sb.run(['config', 'set', 'server.port', String(port)]);
  assert.equal(sb.run(['start']).code, 1, 'no engine installed');
  const dead = sb.run(['start'], { env: { MC_ENGINE_BIN: path.join(sb.root, 'dying-engine'), MC_START_TIMEOUT: '10' } });
  assert.equal(dead.code, 1);
  assert.match(dead.err, /stopped right after start/);
  assert.equal(fs.existsSync(path.join(sb.home, 'run', 'engine.pid')), false);
  assert.match(sb.run(['logs']).out, /boom/);

  const { createServer } = await import('node:net');
  const srv = createServer().listen(port, '127.0.0.1');
  await new Promise((r) => srv.on('listening', r));
  try {
    // async child: the port holder lives in this process, so the event loop must keep turning
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, [sb.cli, 'start'], { env: { ...sb.env, MC_ENGINE_BIN: sb.engine } });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    const code = await new Promise((r) => child.on('exit', r));
    assert.equal(code, 1);
    assert.match(err, new RegExp(`Port ${port} is in use`));
  } finally {
    srv.close();
  }
});

test('a stale pid file is not trusted: status says stopped and removes it', () => {
  const sb = sandbox();
  fs.mkdirSync(path.join(sb.home, 'run'), { recursive: true });
  const f = path.join(sb.home, 'run', 'engine.pid');
  fs.writeFileSync(f, JSON.stringify({ pid: process.pid, started: new Date().toISOString(), match: 'mc-engine-not-this-program' }));
  const r = sb.run(['status', '--json']);
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.out).running, false);
  if (process.platform === 'linux') {
    assert.equal(fs.existsSync(f), false);
    assert.equal(sb.run(['stop']).code, 0, 'stop never signals a pid that belongs to another program');
  }
});

test('service install (system-unit fallback): writes unit files into <home>/services and prints the sudo commands; runs nothing', () => {
  const sb = sandbox();
  const setup = sb.run(['setup', '--yes'], { env: { MC_ENGINE_BIN: sb.engine, MC_MODULES: 'crew', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-fake-core-0001' } });
  assert.equal(setup.code, 0, setup.all);
  const env = { MC_SERVICE_MODE: 'systemd-system' };
  assert.equal(sb.run(['service', 'status'], { env }).code, 1);
  const r = sb.run(['service', 'install'], { env });
  assert.equal(r.code, 0, r.all);
  const dir = path.join(sb.home, 'services');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['0to1-crew-ticker.service', '0to1-engine.service']);
  const unit = fs.readFileSync(path.join(dir, '0to1-engine.service'), 'utf8');
  assert.match(unit, new RegExp(`^ExecStart=${sb.home}/bin/mc-engine start --no-open --port 7777 --bind 127\\.0\\.0\\.1$`, 'm'));
  assert.match(unit, new RegExp(`^EnvironmentFile=-${sb.home}/secrets/core\\.env$`, 'm'));
  assert.match(unit, /^User=\S+$/m);
  assert.match(unit, /^WantedBy=multi-user\.target$/m);
  assert.doesNotMatch(unit, /sk-ant-fake-core-0001/);
  assert.match(r.out, new RegExp(`sudo cp ${dir}/0to1-engine\\.service ${dir}/0to1-crew-ticker\\.service /etc/systemd/system/`));
  assert.match(r.out, /sudo systemctl daemon-reload/);
  assert.match(r.out, /sudo systemctl enable --now 0to1-engine\.service 0to1-crew-ticker\.service/);
  assert.equal(fs.existsSync(path.join(sb.userHome, '.config')), false, 'no user units written in this mode');
  const un = sb.run(['service', 'uninstall']);
  assert.equal(un.code, 0);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.match(sb.run(['service', 'uninstall']).out, /No service is installed/);
});
