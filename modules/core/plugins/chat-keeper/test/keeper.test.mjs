import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, buildResumeCommand, createKeeper, shellQuote } from '../index.mjs';
import { apiBase, claudeProjectDir, engineRoot, tmuxSocket } from '../lib/engine-paths.mjs';

const SESSION_ID = '11111111-2222-3333-4444-555555555555';
const OTHER = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const quiet = () => {
  const lines = [];
  const push = (level) => (...a) => lines.push([level, ...a]);
  return { lines, info: push('info'), warn: push('warn'), error: push('error') };
};

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-keeper-'));
  const root = path.join(home, 'engine');
  const env = { HOME: home, MC_HOME: home, OCTOMUX_DATA_DIR: root, OCTOMUX_PORT: '18901', TMUX_TMPDIR: path.join(home, 'run', 'tmux'), PATH: process.env.PATH }; // engine-internal
  const chat = (id, extra = {}) => {
    fs.mkdirSync(path.join(root, 'chats', id), { recursive: true });
    return { id, status: 'running', harness_id: 'claude-code', task_id: null, harness_session_id: SESSION_ID, label: id, ...extra };
  };
  return { home, root, env, chat };
}

test('engine paths come from the environment, never from constants', () => {
  assert.equal(engineRoot({ OCTOMUX_DATA_DIR: '/x/data', OCTOMUX_HOME: '/x' }), '/x/data'); // engine-internal
  assert.equal(engineRoot({ OCTOMUX_HOME: '/x' }), '/x'); // engine-internal
  assert.equal(engineRoot({ MC_HOME: '/h' }), '/h/engine');
  assert.equal(apiBase({ OCTOMUX_PORT: '8123' }), 'http://127.0.0.1:8123'); // engine-internal
  assert.equal(apiBase({ OCTOMUX_PORT: '8123', OCTOMUX_BIND: '0.0.0.0' }), 'http://127.0.0.1:8123'); // engine-internal
  assert.equal(apiBase({ OCTOMUX_PORT: '8123', OCTOMUX_BIND: '10.1.2.3' }), 'http://10.1.2.3:8123'); // engine-internal
  assert.equal(apiBase({ PORT: '9000' }), 'http://127.0.0.1:9000');
  assert.equal(apiBase({}), null, 'no port in env → no guess');
  assert.equal(tmuxSocket({ OCTOMUX_DATA_DIR: '/x' }), '/x/run/tmux.sock'); // engine-internal
  assert.equal(tmuxSocket({ OCTOMUX_DATA_DIR: '/x', MC_TMUX_SOCKET: '/s/t.sock' }), '/s/t.sock'); // engine-internal
  const long = tmuxSocket({ OCTOMUX_DATA_DIR: `/${'d'.repeat(120)}` }, '/tmp'); // engine-internal
  assert.match(long, /^\/tmp\/octomux-[0-9a-f]{8}\/tmux\.sock$/); // engine-internal
  assert.equal(claudeProjectDir('/a/b.c/d', { HOME: '/h' }), '/h/.claude/projects/-a-b-c-d');
});

test('buildResumeCommand: resume, fork newest, or start with the stored id', () => {
  assert.equal(buildResumeCommand({ harness_session_id: SESSION_ID }, { transcripts: [{ id: SESSION_ID, mtimeMs: 1 }] }), `claude --resume ${SESSION_ID}`);
  assert.equal(
    buildResumeCommand({ harness_session_id: SESSION_ID }, { transcripts: [{ id: OTHER, mtimeMs: 5 }, { id: 'old-old-old', mtimeMs: 1 }] }),
    `claude --resume ${OTHER} --fork-session --session-id ${SESSION_ID}`,
  );
  assert.equal(buildResumeCommand({ harness_session_id: SESSION_ID }, {}), `claude --session-id ${SESSION_ID}`);
  assert.equal(buildResumeCommand({ harness_session_id: null }, {}), 'claude');
  assert.equal(
    buildResumeCommand({ harness_session_id: SESSION_ID, agent: "it's", model: 'mesh:flash' }, { skipPermissions: true, pluginDir: '/p d' }),
    `claude --session-id ${SESSION_ID} --agent 'it'\\''s' --model 'mesh:flash' --dangerously-skip-permissions --plugin-dir '/p d'`,
  );
  // a session id with shell characters is never put on the command line
  assert.equal(buildResumeCommand({ harness_session_id: 'x; rm -rf /' }, {}), 'claude');
  assert.equal(shellQuote('a b'), "'a b'");
});

test('sweep reopens only running standalone Claude chats whose session is gone', async () => {
  const f = fixture();
  const dead = f.chat('deadchat1');
  const alive = f.chat('alivechat');
  const chats = [
    dead, alive,
    f.chat('stopped01', { status: 'stopped' }),
    f.chat('cursor001', { harness_id: 'cursor' }),
    f.chat('intask001', { task_id: 't1' }),
    { id: 'nodirchat', status: 'running', harness_id: 'claude-code', task_id: null, harness_session_id: SESSION_ID },
  ];
  const proj = claudeProjectDir(path.join(f.root, 'chats', 'deadchat1'), f.env);
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, `${SESSION_ID}.jsonl`), '{}\n');

  const calls = [];
  const urls = [];
  const exec = (bin, args, opts) => {
    calls.push({ bin, args, env: opts.env });
    if (args[2] === 'has-session' && args[4] !== '=octomux-chat-alivechat') throw new Error('no session'); // engine-internal
  };
  const logger = quiet();
  const keeper = createKeeper({ env: f.env, logger, exec, fetch: async (url) => { urls.push(url); return { ok: true, json: async () => chats }; } });
  assert.equal(await keeper.sweep(), true);

  assert.deepEqual(urls, ['http://127.0.0.1:18901/api/chats'], 'uses the port from the engine env');
  const sock = path.join(f.root, 'run', 'tmux.sock');
  for (const c of calls) {
    assert.equal(c.bin, 'tmux');
    assert.deepEqual(c.args.slice(0, 2), ['-S', sock]);
    assert.equal(c.env.TMUX_TMPDIR, f.env.TMUX_TMPDIR, 'TMUX_TMPDIR from the env reaches tmux');
  }
  const made = calls.filter((c) => c.args[2] === 'new-session');
  assert.equal(made.length, 1);
  assert.deepEqual(made[0].args.slice(2), ['new-session', '-d', '-s', 'octomux-chat-deadchat1', '-c', path.join(f.root, 'chats', 'deadchat1')]); // engine-internal
  const keys = calls.filter((c) => c.args[2] === 'send-keys');
  assert.deepEqual(keys[0].args.slice(2), ['send-keys', '-t', 'octomux-chat-deadchat1:0', `claude --resume ${SESSION_ID}`, 'Enter']); // engine-internal
  assert.ok(logger.lines.some((l) => l[0] === 'warn' && /folder missing/.test(l[2])));
});

test('sweep returns false while the API is not ready, and when no port is known', async () => {
  const f = fixture();
  const k1 = createKeeper({ env: f.env, logger: quiet(), exec() {}, fetch: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal(await k1.sweep(), false);
  const k2 = createKeeper({ env: f.env, logger: quiet(), exec() {}, fetch: async () => ({ ok: false, status: 503 }) });
  assert.equal(await k2.sweep(), false);
  let fetched = 0;
  const k3 = createKeeper({ env: { ...f.env, OCTOMUX_PORT: '' }, logger: quiet(), exec() {}, fetch: async () => { fetched += 1; } }); // engine-internal
  assert.equal(await k3.sweep(), false);
  assert.equal(fetched, 0);
});

test('a tmux failure for one chat does not stop the sweep', async () => {
  const f = fixture();
  const chats = [f.chat('chataaaa1'), f.chat('chatbbbb2')];
  const created = [];
  const exec = (_b, args) => {
    if (args[2] === 'has-session') throw new Error('gone');
    if (args[2] === 'new-session') { if (args[5].endsWith('chataaaa1')) throw new Error('boom'); created.push(args[5]); }
  };
  const logger = quiet();
  const keeper = createKeeper({ env: f.env, logger, exec, fetch: async () => ({ ok: true, json: async () => chats }) });
  assert.equal(await keeper.sweep(), true);
  assert.deepEqual(created, ['octomux-chat-chatbbbb2']); // engine-internal
  assert.ok(logger.lines.some((l) => l[0] === 'error'));
});

test('apply arms timers and registers a disposer', async () => {
  const disposers = [];
  const logger = quiet();
  await apply({ logger, effect: (d) => disposers.push(d) });
  assert.equal(disposers.length, 1);
  disposers[0]();
  assert.ok(logger.lines.some((l) => /armed/.test(l[1])));
});

test('resume command uses MC_CLAUDE_BIN when set (chat terminals are login shells)', () => {
  assert.equal(buildResumeCommand({ harness_session_id: SESSION_ID }, { transcripts: [], claudeBin: '/h/.0to1/bin/claude' }), `'/h/.0to1/bin/claude' --session-id ${SESSION_ID}`);
  assert.equal(buildResumeCommand({ harness_session_id: SESSION_ID }, { transcripts: [], claudeBin: '' }), `claude --session-id ${SESSION_ID}`);
});
