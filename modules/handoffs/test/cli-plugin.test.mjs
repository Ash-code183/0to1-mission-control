import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import cmd, { defaultFrom, parseNewArgs } from '../cli.mjs';
import { apply } from '../plugin/index.mjs';
import { doctor } from '../doctor.mjs';
import { create, list } from '../lib/handoffs.mjs';

const NOW = new Date(2026, 9, 16, 14, 30);
function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-handoff-cli-'));
  const ctx = { paths: { root: home, handoffs: path.join(home, 'handoffs') } };
  const run = async (argv, { stdin, env = {}, cwd = '/work' } = {}) => {
    const out = [];
    const err = [];
    const input = stdin === undefined ? Object.assign(Readable.from([]), { isTTY: true }) : Readable.from([stdin]);
    const code = await cmd.run(argv, ctx, { stdin: input, out: (s) => out.push(s), err: (s) => err.push(s), env, cwd, now: NOW });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  return { home, dir: ctx.paths.handoffs, ctx, run };
}

test('command module shape', () => {
  assert.equal(cmd.name, 'handoff');
  assert.equal(typeof cmd.summary, 'string');
  assert.equal(typeof cmd.run, 'function');
});

test('parseNewArgs: command flags attach to the step before them', () => {
  const a = parseNewArgs(['vercel', 'login', '--what', 'W', '--why=Y', '--step', 'one', '--server', 'vercel login', '--browser', 'https://x.test', '--step', 'two', '--laptop=ls -la']);
  assert.equal(a.topic, 'vercel login');
  assert.deepEqual([a.what, a.why], ['W', 'Y']);
  assert.deepEqual(a.steps, [
    { text: 'one', commands: [{ where: 'server', command: 'vercel login' }, { where: 'browser', command: 'https://x.test' }] },
    { text: 'two', commands: [{ where: 'laptop', command: 'ls -la' }] },
  ]);
  assert.deepEqual(parseNewArgs(['t', '--server', 'uptime']).steps, [{ text: 'Run this command.', commands: [{ where: 'server', command: 'uptime' }] }]);
  assert.throws(() => parseNewArgs(['t', '--what']), /needs a value/);
  assert.throws(() => parseNewArgs(['t', '--nope', 'x']), /unknown option/);
});

test('defaultFrom: env first, then the chat folder, then "cli"', () => {
  assert.equal(defaultFrom({ MC_FROM: 'ops' }, '/x'), 'ops');
  assert.equal(defaultFrom({ OCTOMUX_TASK_ID: 't42' }, '/x'), 'task:t42'); // engine-internal
  assert.equal(defaultFrom({ MC_CHAT_ID: 'c9' }, '/x'), 'chat:c9');
  assert.equal(defaultFrom({}, '/srv/mc/engine/chats/Ab12Cd34Ef_'), 'chat:Ab12Cd34Ef_');
  assert.equal(defaultFrom({}, '/srv/mc/engine/chats/Ab12Cd34Ef_/sub/dir'), 'chat:Ab12Cd34Ef_');
  assert.equal(defaultFrom({}, '/srv/project'), 'cli');
});

test('handoff new with flags, then list, show, done', async () => {
  const f = fixture();
  const made = await f.run(['new', 'Vercel login', '--what', 'Log in to Vercel', '--why', 'Deploy needs it', '--step', 'Start the login.', '--server', 'vercel login'], { env: { MC_TASK_ID: 't7' } });
  assert.equal(made.code, 0, made.err);
  assert.match(made.out, /Wrote handoff: 2026-10-16-vercel-login\.txt/);
  assert.match(made.out, /waiting on you: 2026-10-16-vercel-login\.txt/);
  assert.equal(fs.readFileSync(path.join(f.dir, '2026-10-16-vercel-login.txt'), 'utf8'),
    'WHAT: Log in to Vercel\nWHY: Deploy needs it\nFROM: task:t7\n\n1. Start the login.\n[server] vercel login\n');

  const again = await f.run(['new', 'vercel login', '--what', 'Log in to Vercel now', '--why', 'Deploy needs it']);
  assert.match(again.out, /Updated handoff: 2026-10-16-vercel-login\.txt/);
  assert.equal(fs.readdirSync(f.dir).length, 1);

  const listed = await f.run(['list']);
  assert.match(listed.out, /^open {2}2026-10-16-vercel-login\.txt {2}Log in to Vercel now {2}\[0 steps, 0 commands, from cli\]$/);
  const json = JSON.parse((await f.run(['list', '--json'])).out);
  assert.equal(json[0].file, '2026-10-16-vercel-login.txt');
  assert.equal(json[0].text, undefined);

  const shown = await f.run(['show', 'vercel-login']);
  assert.match(shown.out, /# 2026-10-16-vercel-login\.txt \(open\)\nWHAT: Log in to Vercel now/);
  assert.equal((await f.run(['show', 'nope'])).code, 1);

  const done = await f.run(['done', '2026-10-16-vercel-login.txt']);
  assert.deepEqual([done.code, done.out], [0, 'Done: 2026-10-16-vercel-login.txt']);
  assert.equal((await f.run(['list'])).out, 'No open handoffs.');
  assert.match((await f.run(['list', '--all'])).out, /^done {2}2026-10-16/);
  const twice = await f.run(['done', '2026-10-16-vercel-login.txt']);
  assert.equal(twice.code, 1);
  assert.match(twice.err, /no open handoff/);
});

test('handoff new reads the body from stdin', async () => {
  const f = fixture();
  const body = 'WHAT: Pay the invoice\nWHY: The domain expires\n\n1. Open billing.\n[browser] https://example.com/billing\n';
  const r = await f.run(['new', 'pay invoice'], { stdin: body, cwd: '/h/engine/chats/chat1234' });
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(path.join(f.dir, '2026-10-16-pay-invoice.txt'), 'utf8'),
    'WHAT: Pay the invoice\nWHY: The domain expires\nFROM: chat:chat1234\n\n1. Open billing.\n[browser] https://example.com/billing\n');
  // --stdin with flags: the flags fill the header, stdin holds only the steps
  const s = await f.run(['new', 'dns', '--stdin', '--what', 'Add a DNS record', '--why', 'Mail needs it'], { stdin: '1. Add the TXT record.\n' });
  assert.equal(s.code, 0, s.err);
  assert.match(fs.readFileSync(path.join(f.dir, '2026-10-16-dns.txt'), 'utf8'), /^WHAT: Add a DNS record\nWHY: Mail needs it\nFROM: cli\n\n1\. Add the TXT record\.\n$/);
});

test('handoff new: usage errors and the secret guard', async () => {
  const f = fixture();
  assert.equal((await f.run(['new'])).code, 2);
  const noBody = await f.run(['new', 'topic']); // TTY stdin, no flags
  assert.equal(noBody.code, 2);
  assert.match(noBody.err, /--what and --why/);
  assert.equal((await f.run(['new', 'topic'], { stdin: '  \n' })).code, 2);
  assert.equal((await f.run(['new', 'topic', '--what', 'x'])).code, 1, 'WHY is required');
  const value = 'gh' + 'p_' + 'Zz9'.repeat(12);
  const leak = await f.run(['new', 'topic', '--what', 'Set the token', '--why', 'CI', '--step', 'Run it', '--server', `export GH_TOKEN=${value}`]);
  assert.equal(leak.code, 3);
  assert.match(leak.err, /looks like it holds a secret/);
  assert.ok(!leak.err.includes(value));
  assert.equal(fs.existsSync(f.dir), false, 'nothing was written');
  assert.equal((await f.run(['bogus'])).code, 2);
  assert.equal((await f.run(['help'])).code, 0);
});

// ── plugin ───────────────────────────────────────────────────────────────────────────────────────
function fakePluginCtx({ grants = ['http.route', 'records.define', 'records.write', 'ui.panel', 'ui.action'] } = {}) {
  const seen = { routes: new Map(), stores: [], panels: [], actions: [], puts: [], disposers: [], log: [] };
  const need = (g) => { if (!grants.includes(g)) throw new Error(`plugin "handoffs": capability "${g}" is not granted.\n    grants: [${g}]`); };
  const push = (l) => (...a) => seen.log.push([l, ...a]);
  const ctx = {
    logger: { info: push('info'), warn: push('warn'), error: push('error') },
    http: { route: (m, p, h) => { need('http.route'); seen.routes.set(`${m} ${p}`, h); } },
    records: {
      define: (d) => { need('records.define'); seen.stores.push(d); },
      put: async (name, rec) => { need('records.write'); seen.puts.push([name, rec]); },
    },
    ui: { panel: (b) => { need('ui.panel'); seen.panels.push(b); }, action: (a) => { need('ui.action'); seen.actions.push(a); } },
    effect: (d) => seen.disposers.push(d),
  };
  const call = async (key, req = {}) => {
    const out = { code: 0, body: undefined };
    const res = { status(c) { out.code = c; return res; }, json(b) { out.body = b; } };
    await seen.routes.get(key)({ params: {}, query: {}, headers: {}, ...req }, res);
    return out;
  };
  return { ctx, seen, call };
}
const sample = (dir, topic = 'vercel login') => create({ dir, topic, what: `Do ${topic}`, why: 'needed', from: 'chat:c1', steps: [{ text: 'Run it.', commands: [{ where: 'server', command: 'vercel login' }] }], now: NOW });

test('plugin: routes list, show and done', async () => {
  const f = fixture();
  sample(f.dir);
  sample(f.dir, 'dns record');
  const p = fakePluginCtx();
  await apply(p.ctx, { dir: f.dir, refreshMs: 3_600_000 });
  assert.deepEqual([...p.seen.routes.keys()].sort(), ['GET /list', 'GET /show/:file', 'POST /done/:file']);

  const l = await p.call('GET /list');
  assert.equal(l.code, 200);
  assert.deepEqual(l.body.handoffs.map((h) => h.file), ['2026-10-16-dns-record.txt', '2026-10-16-vercel-login.txt']);
  assert.deepEqual(l.body.handoffs[1].steps[0].commands, [{ where: 'server', command: 'vercel login' }]);
  assert.equal(l.body.handoffs[0].text, undefined);
  assert.equal(l.body.handoffs[0].path, undefined, 'server paths are not sent to the browser');

  assert.equal((await p.call('GET /show/:file', { params: { file: '2026-10-16-dns-record.txt' } })).body.what, 'Do dns record');
  assert.equal((await p.call('GET /show/:file', { params: { file: '../secrets/core.env' } })).code, 404);

  const d = await p.call('POST /done/:file', { params: { file: '2026-10-16-dns-record.txt' } });
  assert.deepEqual(d, { code: 200, body: { file: '2026-10-16-dns-record.txt', status: 'done' } });
  assert.equal((await p.call('POST /done/:file', { params: { file: '2026-10-16-dns-record.txt' } })).code, 404);
  assert.equal((await p.call('POST /done/:file', { params: { file: '..%2F..%2Fx' } })).code, 404);
  assert.deepEqual((await p.call('GET /list', { query: { status: 'done' } })).body.handoffs.map((h) => h.status), ['done']);
  assert.deepEqual((await p.call('GET /list', { query: { status: 'weird' } })).body.status, 'open');
  p.seen.disposers.forEach((x) => x());
});

test('plugin: panel record holds the open handoffs as Markdown and follows changes', async () => {
  const f = fixture();
  sample(f.dir);
  const p = fakePluginCtx();
  const { refresh } = await apply(p.ctx, { dir: f.dir, refreshMs: 3_600_000 });
  assert.deepEqual(p.seen.stores, [{ name: 'open', scope: 'durable', mode: 'upsert', key: 'id' }]);
  assert.deepEqual(p.seen.panels, [{ slot: 'settings.card', record: 'open', as: 'markdown', value: 'markdown', title: 'Handoffs: waiting for you' }]);
  assert.equal(p.seen.puts.length, 1);
  const [store, rec] = p.seen.puts[0];
  assert.equal(store, 'open');
  assert.equal(rec.id, 'open');
  assert.equal(rec.count, 1);
  assert.match(rec.markdown, /### Do vercel login[\s\S]*```\n {3}vercel login\n {3}```/);

  await refresh();
  assert.equal(p.seen.puts.length, 1, 'no write when nothing changed');

  // the "Mark handoff done" action moves the file and rewrites the panel
  assert.equal(p.seen.actions.length, 1);
  const action = p.seen.actions[0];
  assert.deepEqual([action.id, action.label, action.slot], ['done', 'Mark handoff done', 'settings.card']);
  assert.deepEqual(action.schema.required, ['file']);
  assert.deepEqual(await action.run({ input: { file: 'vercel-login' } }), { message: 'Done: 2026-10-16-vercel-login.txt' });
  assert.equal(list({ dir: f.dir }).length, 0);
  assert.equal(p.seen.puts.at(-1)[1].count, 0);
  assert.equal(p.seen.puts.at(-1)[1].markdown, '_No open handoffs._');
  await assert.rejects(() => action.run({ input: { file: 'vercel-login' } }), /no open handoff/);
  p.seen.disposers.forEach((x) => x());
});

test('plugin: with only http.route granted it still mounts and serves JSON', async () => {
  const f = fixture();
  sample(f.dir);
  const p = fakePluginCtx({ grants: ['http.route'] });
  await apply(p.ctx, { dir: f.dir });
  assert.equal(p.seen.panels.length, 0);
  assert.equal(p.seen.actions.length, 0);
  assert.equal(p.seen.puts.length, 0);
  assert.equal(p.seen.disposers.length, 0, 'no timers without the panel');
  assert.equal(p.seen.log.filter((l) => l[0] === 'warn').length, 2);
  assert.equal((await p.call('GET /list')).body.handoffs.length, 1);
  assert.equal((await p.call('POST /done/:file', { params: { file: 'vercel-login' } })).code, 200);
});

test('doctor reports the folder and the open count', async () => {
  const f = fixture();
  sample(f.dir);
  const r = await doctor(f.ctx);
  assert.deepEqual(r.map((x) => [x.name, x.ok]), [['handoff folder', true], ['open handoffs', true]]);
  assert.match(r[1].detail, /1 waiting/);
});
