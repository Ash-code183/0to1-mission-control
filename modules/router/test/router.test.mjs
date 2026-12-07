// Router tests: the bash shim against a fake `claude`, plus the provider and settings helpers.
// No network. Everything lives in temp folders (MC_HOME, HOME).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeCtx } from '../../../cli/lib/ctx.mjs';
import { installShims, findReal } from '../setup.mjs';
import { loadProviders, resolveRoute, mergeSettings, writeProviders, validateProvider, RouteError } from '../lib/providers.mjs';
import providersCmd from '../cli.mjs';
import modelsCmd, { allModels } from '../cli-models.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SECRET = 'sk-test-PROVIDER-0001';
const TASK_VAR = 'OCTOMUX_TASK_ID'; // engine-internal: the engine sets it for task agents

const FAKE_CLAUDE = `#!/usr/bin/env bash
echo "REAL-CLAUDE"
for a in "$@"; do printf 'ARG:%s\\n' "$a"; done
for v in ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_API_KEY ANTHROPIC_MODEL ANTHROPIC_DEFAULT_HAIKU_MODEL \\
  ANTHROPIC_SMALL_FAST_MODEL CLAUDE_CODE_SUBAGENT_MODEL CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CODE_MAX_CONTEXT_TOKENS; do
  printf 'ENV:%s=%s\\n' "$v" "\${!v-<unset>}"
done
`;
const FAKE_CLI = `#!/usr/bin/env bash
echo "PRIVATE-CLI"
for a in "$@"; do printf 'ARG:%s\\n' "$a"; done
printf 'ENV:MC_REAL_CLAUDE=%s\\n' "\${MC_REAL_CLAUDE-<unset>}"
`;

/** A complete sandbox: fake real claude, fake app (real modules + cli/lib, fake CLI entry), shims installed. */
function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-router-')));
  const home = path.join(root, 'mc');
  const app = path.join(root, 'app');
  const realbin = path.join(root, 'realbin');
  const work = path.join(root, 'work');
  for (const d of [home, path.join(app, 'cli', 'bin'), path.join(app, 'modules'), realbin, work, path.join(root, 'userhome')]) fs.mkdirSync(d, { recursive: true });
  // only the router module: other modules (roles, …) must not change what these tests see
  fs.symlinkSync(path.join(REPO, 'modules', 'router'), path.join(app, 'modules', 'router'));
  fs.symlinkSync(path.join(REPO, 'cli', 'lib'), path.join(app, 'cli', 'lib'));
  fs.writeFileSync(path.join(app, 'cli', 'bin', '0to1.mjs'), FAKE_CLI, { mode: 0o755 });
  fs.writeFileSync(path.join(realbin, 'claude'), FAKE_CLAUDE, { mode: 0o755 });
  const ctx = makeCtx({ home });
  installShims(ctx);
  const env = {
    HOME: path.join(root, 'userhome'), MC_HOME: home, MC_APP: app,
    PATH: `${ctx.paths.bin}:${realbin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth-account-token', ANTHROPIC_API_KEY: 'account-api-key',
  };
  const run = (args, { cwd = work, extraEnv = {} } = {}) => {
    const r = spawnSync(path.join(ctx.paths.bin, 'claude'), args, { cwd, env: { ...env, ...extraEnv }, encoding: 'utf8' });
    const lines = r.stdout.split('\n');
    return {
      code: r.status, stdout: r.stdout, stderr: r.stderr,
      who: lines[0],
      args: r.stdout.split('\nARG:').slice(1).map((s) => s.split('\nENV:')[0].replace(/\n$/, '')),
      env: Object.fromEntries(lines.filter((l) => l.startsWith('ENV:')).map((l) => { const i = l.indexOf('='); return [l.slice(4, i), l.slice(i + 1)]; })),
    };
  };
  return { root, home, app, realbin, work, ctx, env, run };
}

function addProvider(sb) {
  writeProviders({ providers: {
    mesh: {
      label: 'Mesh', base_url: 'https://api.example.test/', key: 'MESH_API_KEY',
      models: { flash: 'deepseek/deepseek-flash', big: { model: 'vendor/big-1', label: 'Big One', context: 262144 } },
      small_fast_model: 'deepseek/deepseek-flash', context: 1000000,
    },
    own: { base_url: 'http://127.0.0.1:4000', key: 'OWN_API_KEY', auth: 'api-key', models: { main: 'my-model' } },
  } }, sb.ctx.paths);
  sb.ctx.secrets.set('models', 'MESH_API_KEY', SECRET);
  sb.ctx.secrets.set('models', 'OWN_API_KEY', 'own-key-000042');
}

test('setup hook: installs both shims, is idempotent, finds the real claude', () => {
  const sb = sandbox();
  for (const n of ['claude', 'cursor-agent']) {
    const st = fs.statSync(path.join(sb.ctx.paths.bin, n));
    assert.equal(st.mode & 0o777, 0o755);
  }
  assert.equal(fs.readFileSync(path.join(sb.ctx.paths.bin, '.mc-app'), 'utf8').trim(), sb.ctx.app);
  assert.deepEqual(installShims(sb.ctx), []); // second run changes nothing
  assert.equal(findReal('claude', sb.ctx, sb.env.PATH), path.join(sb.realbin, 'claude'));
  // a second copy of the shim earlier on PATH is skipped too (marker check)
  const other = path.join(sb.root, 'otherbin');
  fs.mkdirSync(other);
  fs.copyFileSync(path.join(sb.ctx.paths.bin, 'claude'), path.join(other, 'claude'));
  assert.equal(findReal('claude', sb.ctx, `${other}:${sb.env.PATH}`), path.join(sb.realbin, 'claude'));
  const r = sb.run(['-p', 'hi'], { extraEnv: { PATH: `${sb.ctx.paths.bin}:${other}:${sb.env.PATH}` } });
  assert.equal(r.who, 'REAL-CLAUDE');
});

test('no --model: plain Claude, args and account credential untouched', () => {
  const sb = sandbox();
  addProvider(sb);
  const r = sb.run(['-p', 'hello world', '--session-id', 'abc']);
  assert.equal(r.code, 0);
  assert.equal(r.who, 'REAL-CLAUDE');
  assert.deepEqual(r.args, ['-p', 'hello world', '--session-id', 'abc']);
  assert.equal(r.env.CLAUDE_CODE_OAUTH_TOKEN, 'oauth-account-token');
  assert.equal(r.env.ANTHROPIC_BASE_URL, '<unset>');
  assert.ok(!fs.existsSync(path.join(sb.home, 'logs', 'model-usage.log')));
  // a normal Claude model name, and an id with a colon that is not a provider, pass through
  assert.deepEqual(sb.run(['--model', 'opus', '-p', 'x']).args, ['--model', 'opus', '-p', 'x']);
  const arn = sb.run(['--model=vendor.model-v2:0', '-p', 'x']);
  assert.equal(arn.code, 0);
  assert.deepEqual(arn.args, ['--model=vendor.model-v2:0', '-p', 'x']);
  assert.equal(arn.env.CLAUDE_CODE_OAUTH_TOKEN, 'oauth-account-token');
});

test('provider model: env set, account credential removed, launch logged without prompt text', () => {
  const sb = sandbox();
  addProvider(sb);
  const r = sb.run(['--model', 'mesh:flash', '-p', 'my secret prompt']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.args, ['--model', 'deepseek/deepseek-flash', '-p', 'my secret prompt']);
  assert.equal(r.env.ANTHROPIC_BASE_URL, 'https://api.example.test');
  assert.equal(r.env.ANTHROPIC_AUTH_TOKEN, SECRET);
  assert.equal(r.env.ANTHROPIC_API_KEY, '<unset>');
  assert.equal(r.env.CLAUDE_CODE_OAUTH_TOKEN, '<unset>');
  assert.equal(r.env.ANTHROPIC_MODEL, 'deepseek/deepseek-flash');
  assert.equal(r.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'deepseek/deepseek-flash');
  assert.equal(r.env.CLAUDE_CODE_SUBAGENT_MODEL, 'deepseek/deepseek-flash');
  assert.equal(r.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '1000000');
  const log = fs.readFileSync(path.join(sb.home, 'logs', 'model-usage.log'), 'utf8');
  assert.match(log, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\tmodel=mesh:flash\tcwd=.*work\n$/);
  assert.ok(!log.includes('secret prompt') && !log.includes(SECRET));

  const eq = sb.run(['--model=mesh:big']);
  assert.deepEqual(eq.args, ['--model=vendor/big-1']);
  assert.equal(eq.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '262144');
  assert.equal(eq.env.ANTHROPIC_SMALL_FAST_MODEL, 'deepseek/deepseek-flash');

  const own = sb.run(['--model', 'own:main']);
  assert.equal(own.env.ANTHROPIC_API_KEY, 'own-key-000042'); // auth: api-key
  assert.equal(own.env.ANTHROPIC_AUTH_TOKEN, '<unset>');
  assert.equal(own.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:4000');

  const full = sb.run(['--model', 'mesh:vendor/any-model']); // full id with a slash needs no alias
  assert.deepEqual(full.args, ['--model', 'vendor/any-model']);
});

test('provider model: unknown alias or missing key stops the launch (never falls back to Claude)', () => {
  const sb = sandbox();
  addProvider(sb);
  const bad = sb.run(['--model', 'mesh:nope']);
  assert.equal(bad.code, 2);
  assert.notEqual(bad.who, 'REAL-CLAUDE');
  assert.match(bad.stderr, /unknown model "nope"/);
  sb.ctx.secrets.remove('MESH_API_KEY');
  const nokey = sb.run(['--model', 'mesh:flash']);
  assert.equal(nokey.code, 2);
  assert.match(nokey.stderr, /MESH_API_KEY is not set/);
  assert.ok(!nokey.stdout.includes('REAL-CLAUDE'));
});

test('private model: routes to `0to1 private`, strips engine wiring, sticks to the folder', () => {
  const sb = sandbox();
  const r = sb.run(['--model', 'private:glm', '--plugin-dir', '/x/plugin', '--mcp-config=/x/mcp.json', '--settings', '/x/s.json',
    '--session-id', 'sess-1', '-p', 'hi there']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.who, 'PRIVATE-CLI');
  assert.deepEqual(r.args, ['private', 'glm', '--session-id', 'sess-1', '-p', 'hi there']);
  assert.equal(r.env.MC_REAL_CLAUDE, path.join(sb.realbin, 'claude'));
  const key = sb.work.replace(/[^A-Za-z0-9]/g, '-');
  assert.equal(fs.readFileSync(path.join(sb.home, 'private', 'sticky.d', key), 'utf8'), 'glm\n');

  // later launch in the same folder, no --model: still private
  const again = sb.run(['-p', 'next']);
  assert.equal(again.who, 'PRIVATE-CLI');
  assert.deepEqual(again.args, ['private', 'glm', '-p', 'next']);
  // even an explicit Claude or provider model does not leave private mode
  addProvider(sb);
  assert.equal(sb.run(['--model', 'opus']).who, 'PRIVATE-CLI');
  assert.deepEqual(sb.run(['--model', 'mesh:flash', '-p', 'x']).args, ['private', 'glm', '-p', 'x']);
  // a new private model replaces the pin
  assert.deepEqual(sb.run(['--model=private:qwen']).args, ['private', 'qwen']);
  assert.deepEqual(sb.run([]).args, ['private', 'qwen']);
  // another folder is not private
  const other = path.join(sb.root, 'other');
  fs.mkdirSync(other);
  assert.equal(sb.run(['-p', 'x'], { cwd: other }).who, 'REAL-CLAUDE');
});

test('private model: an existing private conversation turns --session-id into --resume', () => {
  const sb = sandbox();
  const key = sb.work.replace(/[^A-Za-z0-9]/g, '-');
  const store = path.join(sb.home, 'private', 'claude', 'projects', key);
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, 'sess-old.jsonl'), '{}\n');
  assert.deepEqual(sb.run(['--model', 'private:glm', '--session-id', 'sess-old']).args, ['private', 'glm', '--resume', 'sess-old']);
  assert.deepEqual(sb.run(['--session-id', 'sess-new']).args, ['private', 'glm', '--session-id', 'sess-new']);
});

test('private model: missing CLI entry stops the launch instead of using Claude', () => {
  const sb = sandbox();
  fs.rmSync(path.join(sb.app, 'cli', 'bin', '0to1.mjs'));
  const r = sb.run(['--model', 'private:glm']);
  assert.equal(r.code, 2);
  assert.ok(!r.stdout.includes('REAL-CLAUDE'));
});

test('memory: --settings injected for chats and tasks, merged when one is already passed', () => {
  const sb = sandbox();
  const mem = path.join(sb.home, 'memory');
  fs.mkdirSync(mem, { recursive: true });
  const chatFile = path.join(mem, 'settings-chat.json');
  const taskFile = path.join(mem, 'settings-task.json');
  const ours = { env: { A: 'ours', B: 'ours' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mem-stop' }] }] }, permissions: { allow: ['Read'] } };
  fs.writeFileSync(chatFile, JSON.stringify(ours));
  fs.writeFileSync(taskFile, JSON.stringify({ env: { TASK: '1' } }));
  const chat = path.join(sb.home, 'engine', 'chats', 'c1');
  fs.mkdirSync(chat, { recursive: true });

  // outside a chat folder and without a task: nothing added
  assert.deepEqual(sb.run(['-p', 'x']).args, ['-p', 'x']);
  // chat folder: a session-settings file = base (skip the bypass-mode warning) + the chat memory settings
  const sessChat = path.join(sb.home, 'state', 'session-settings-chat.json');
  assert.deepEqual(sb.run(['-p', 'x'], { cwd: chat }).args, ['--settings', sessChat, '-p', 'x']);
  assert.deepEqual(JSON.parse(fs.readFileSync(sessChat, 'utf8')), { skipDangerousModePermissionPrompt: true, ...ours });
  // task (engine sets the task id)
  const sessTask = path.join(sb.home, 'state', 'session-settings-task.json');
  assert.deepEqual(sb.run(['-p', 'x'], { extraEnv: { [TASK_VAR]: 't1' } }).args, ['--settings', sessTask, '-p', 'x']);
  assert.deepEqual(JSON.parse(fs.readFileSync(sessTask, 'utf8')), { skipDangerousModePermissionPrompt: true, env: { TASK: '1' } });

  // caller already passes --settings (a file): merged file replaces it
  const theirsFile = path.join(sb.root, 'theirs.json');
  const theirs = { env: { B: 'theirs', C: 'theirs' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'engine-stop' }] }], PreToolUse: [{ matcher: 'Bash', hooks: [] }] }, permissions: { allow: ['Bash'] } };
  fs.writeFileSync(theirsFile, JSON.stringify(theirs));
  const m = sb.run(['--settings', theirsFile, '-p', 'x'], { cwd: chat });
  assert.equal(m.args.length, 4);
  assert.equal(m.args[0], '--settings');
  assert.notEqual(m.args[1], theirsFile);
  const merged = JSON.parse(fs.readFileSync(m.args[1], 'utf8'));
  assert.deepEqual(merged.env, { A: 'ours', B: 'theirs', C: 'theirs' });
  assert.deepEqual(merged.hooks.Stop.map((h) => h.hooks[0].command), ['mem-stop', 'engine-stop']);
  assert.equal(merged.hooks.PreToolUse.length, 1);
  assert.deepEqual(merged.permissions.allow, ['Bash']); // not a hooks array: theirs wins
  assert.equal(merged.skipDangerousModePermissionPrompt, true);
  assert.equal(fs.statSync(m.args[1]).mode & 0o777, 0o600);
  // same input → same file (no pile-up); JSON string form and --settings= form work too
  assert.equal(sb.run(['--settings', theirsFile, '-p', 'x'], { cwd: chat }).args[1], m.args[1]);
  const inline = sb.run([`--settings=${JSON.stringify({ env: { Z: '1' } })}`], { cwd: chat });
  assert.match(inline.args[0], /^--settings=.*merged-[0-9a-f]+\.json$/);
  assert.deepEqual(JSON.parse(fs.readFileSync(inline.args[0].slice('--settings='.length), 'utf8')).env, { A: 'ours', B: 'ours', Z: '1' });
  // unreadable caller settings: keep the caller's value untouched
  assert.deepEqual(sb.run(['--settings', '/nonexistent.json'], { cwd: chat }).args, ['--settings', '/nonexistent.json']);
});

test('worker prompt: appended for tasks only; combined with provider routing', () => {
  const sb = sandbox();
  // own app copy so the test controls modules/roles/worker.md
  const app2 = path.join(sb.root, 'app2');
  fs.mkdirSync(path.join(app2, 'modules', 'roles'), { recursive: true });
  fs.mkdirSync(path.join(app2, 'cli'), { recursive: true });
  fs.symlinkSync(path.join(REPO, 'modules', 'router'), path.join(app2, 'modules', 'router'));
  fs.symlinkSync(path.join(REPO, 'cli', 'lib'), path.join(app2, 'cli', 'lib'));
  const text = 'You are a worker.\nLine "two" with $dollar and `ticks`.';
  fs.writeFileSync(path.join(app2, 'modules', 'roles', 'worker.md'), text + '\n');
  const e = { MC_APP: app2 };
  assert.deepEqual(sb.run(['-p', 'x'], { extraEnv: e }).args, ['-p', 'x']); // no task id
  // a task session always gets the session settings (unattended start), even without memory
  const sessTask = path.join(sb.home, 'state', 'session-settings-task.json');
  const t = sb.run(['-p', 'x'], { extraEnv: { ...e, [TASK_VAR]: 't9' } });
  assert.deepEqual(t.args, ['--append-system-prompt', text, '--settings', sessTask, '-p', 'x']);
  // caller already has an appended prompt: ours goes first, in the same flag
  const both = sb.run(['--append-system-prompt', 'engine text', '-p', 'x'], { extraEnv: { ...e, [TASK_VAR]: 't9' } });
  assert.deepEqual(both.args, ['--settings', sessTask, '--append-system-prompt', `${text}\n\nengine text`, '-p', 'x']);
  // with a provider model and task memory at once
  addProvider(sb);
  fs.mkdirSync(path.join(sb.home, 'memory'), { recursive: true });
  const taskFile = path.join(sb.home, 'memory', 'settings-task.json');
  fs.writeFileSync(taskFile, '{}');
  const all = sb.run(['--model', 'mesh:flash', '-p', 'x'], { extraEnv: { ...e, [TASK_VAR]: 't9' } });
  assert.deepEqual(all.args, ['--append-system-prompt', text, '--settings', sessTask, '--model', 'deepseek/deepseek-flash', '-p', 'x']);
  assert.ok(fs.existsSync(taskFile));
  assert.equal(all.env.ANTHROPIC_AUTH_TOKEN, SECRET);
});

test('providers lib: picker list, resolve errors, validation, settings merge', () => {
  const sb = sandbox();
  addProvider(sb);
  assert.deepEqual(loadProviders(sb.ctx), [
    { id: 'mesh:flash', label: 'Mesh: flash', provider: 'mesh' },
    { id: 'mesh:big', label: 'Big One', provider: 'mesh' },
    { id: 'own:main', label: 'own: main', provider: 'own' },
  ]);
  assert.throws(() => resolveRoute('nope', 'x', sb.ctx.paths), (e) => e instanceof RouteError && e.code === 'no-provider');
  assert.throws(() => resolveRoute('own', 'x', sb.ctx.paths), (e) => e.code === 'unknown-alias');
  assert.ok(validateProvider('private', { base_url: 'https://x', key: 'A_KEY' }).some((e) => /reserved/.test(e)));
  assert.ok(validateProvider('ok', { base_url: 'ftp://x', key: 'lower' }).length === 2);
  assert.deepEqual(validateProvider('ok', { base_url: 'https://x', key: 'A_KEY', models: { a: 'm' } }), []);
  assert.deepEqual(mergeSettings({ a: 1, hooks: { X: [1] }, l: [1] }, { a: 2, hooks: { X: [2], Y: [3] }, l: [2] }),
    { a: 2, hooks: { X: [1, 2], Y: [3] }, l: [2] });
});

test('cli: providers add / list / rm and models', async () => {
  const sb = sandbox();
  const lines = [];
  const ctx = { ...sb.ctx, isInteractive: () => false, log: { ...sb.ctx.log, info: (...a) => lines.push(a.join(' ')), ok: (...a) => lines.push(a.join(' ')), dim: () => {}, warn: (...a) => lines.push(a.join(' ')), err: (...a) => lines.push(a.join(' ')) } };
  process.env.MC_NONINTERACTIVE = '1';
  process.env.OPENROUTER_API_KEY = 'or-key-value-9999';
  try {
    assert.equal(await providersCmd.run(['add', 'openrouter', '--base-url', 'https://openrouter.example/api', '--model', 'fast=vendor/fast-1', '--model=big=vendor/big-2', '--small-fast', 'vendor/fast-1'], ctx), 0);
  } finally {
    delete process.env.OPENROUTER_API_KEY;
  }
  assert.equal(ctx.secrets.get('OPENROUTER_API_KEY'), 'or-key-value-9999');
  assert.deepEqual(ctx.secrets.list(), [{ name: 'OPENROUTER_API_KEY', scope: 'models' }]);
  const file = fs.readFileSync(path.join(sb.home, 'providers.json'), 'utf8');
  assert.ok(!file.includes('or-key-value-9999')); // the file holds the secret name only
  assert.deepEqual(loadProviders(ctx).map((m) => m.id), ['openrouter:fast', 'openrouter:big']);
  // add again without a key in env: keeps the stored key, adds an alias
  assert.equal(await providersCmd.run(['add', 'openrouter', '--model', 'third=vendor/third'], ctx), 0);
  assert.equal(ctx.secrets.get('OPENROUTER_API_KEY'), 'or-key-value-9999');
  assert.equal(loadProviders(ctx).length, 3);
  lines.length = 0;
  assert.equal(await providersCmd.run(['list'], ctx), 0);
  assert.ok(lines.some((l) => l.includes('openrouter:fast')) && !lines.join('\n').includes('or-key-value'));
  assert.equal(await providersCmd.run(['add', 'private', '--base-url', 'https://x', '--no-key'], ctx), 2);

  const models = await allModels(ctx);
  assert.ok(models.some((m) => m.group === 'claude' && m.id === 'opus'));
  assert.ok(models.some((m) => m.group === 'provider' && m.id === 'openrouter:third'));
  assert.equal(await modelsCmd.run([], ctx), 0);

  assert.equal(await providersCmd.run(['rm', 'openrouter'], ctx), 0);
  assert.equal(ctx.secrets.has('OPENROUTER_API_KEY'), false);
  assert.deepEqual(loadProviders(ctx), []);
  assert.equal(await providersCmd.run(['rm', 'openrouter'], ctx), 1);
  delete process.env.MC_NONINTERACTIVE;
});

test('cursor-agent shim: finds the real program, adds trust flags and the shared rule for a workspace', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.realbin, 'cursor-agent'), '#!/usr/bin/env bash\necho REAL-CURSOR\nfor a in "$@"; do printf \'ARG:%s\\n\' "$a"; done\n', { mode: 0o755 });
  fs.writeFileSync(path.join(sb.home, 'cursor-rule.mdc'), 'rule text\n');
  const run = (args) => spawnSync(path.join(sb.ctx.paths.bin, 'cursor-agent'), args, { cwd: sb.work, env: sb.env, encoding: 'utf8' });
  assert.equal(run(['chat']).stdout, 'REAL-CURSOR\nARG:chat\n');
  const r = run(['--workspace', sb.work, '-p', 'do it']);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `REAL-CURSOR\nARG:--trust\nARG:--approve-mcps\nARG:--workspace\nARG:${sb.work}\nARG:-p\nARG:do it\n`);
  assert.equal(fs.readFileSync(path.join(sb.work, '.cursor', 'rules', 'mission-control.mdc'), 'utf8'), 'rule text\n');
  assert.match(fs.readFileSync(path.join(sb.home, 'logs', 'cursor-agent.log'), 'utf8'), /^### \d{4}-/);
});
