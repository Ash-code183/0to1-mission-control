import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertNoSecrets, create, find, findSecrets, handoffsDir, HandoffSecretError, list, localDate, markDone, parse, read, render, slugify, toMarkdown,
} from '../lib/handoffs.mjs';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-handoffs-')), 'handoffs');
const NOW = new Date(2026, 9, 16, 14, 30); // local time
const base = { topic: 'Vercel login', what: 'Log in to Vercel on the server', why: 'The deploy needs an account session', from: 'chat:abc123' };
const steps = [
  { text: 'Open a terminal on the server.', commands: [{ where: 'server', command: 'vercel login' }] },
  { text: 'Approve the login in the browser.', commands: [{ where: 'browser', command: 'https://vercel.com/device' }] },
  { text: 'Tell the agent you are done.' },
];

test('slugify and localDate', () => {
  assert.equal(slugify('  Vercel Login!! '), 'vercel-login');
  assert.equal(slugify('DNS: add A record (café)'), 'dns-add-a-record-cafe');
  assert.equal(slugify('../../etc/passwd'), 'etc-passwd');
  assert.equal(slugify('x'.repeat(200)).length, 60);
  assert.throws(() => slugify('!!!'), /letter or digit/);
  assert.equal(localDate(NOW), '2026-10-16');
  assert.equal(handoffsDir('/x/home'), '/x/home/handoffs');
});

test('render writes WHAT/WHY/FROM, a blank line, numbered steps, one tagged command per line', () => {
  assert.equal(render({ ...base, steps }), [
    'WHAT: Log in to Vercel on the server',
    'WHY: The deploy needs an account session',
    'FROM: chat:abc123',
    '',
    '1. Open a terminal on the server.',
    '[server] vercel login',
    '2. Approve the login in the browser.',
    '[browser] https://vercel.com/device',
    '3. Tell the agent you are done.',
    '',
  ].join('\n'));
  assert.throws(() => render({ ...base, steps: [{ text: 'x', commands: [{ where: 'moon', command: 'ls' }] }] }), /unknown place/);
  assert.throws(() => render({ ...base, steps: [{ text: 'x', commands: [{ where: 'server', command: 'a\nb' }] }] }), /one line/);
  assert.match(render({ ...base, what: 'two\nlines' }), /^WHAT: two lines\n/);
});

test('parse reads the fields, steps and commands back (round trip)', () => {
  const p = parse(render({ ...base, steps }));
  assert.equal(p.what, base.what);
  assert.equal(p.why, base.why);
  assert.equal(p.from, base.from);
  assert.deepEqual(p.steps, [
    { n: 1, text: 'Open a terminal on the server.', commands: [{ where: 'server', command: 'vercel login' }] },
    { n: 2, text: 'Approve the login in the browser.', commands: [{ where: 'browser', command: 'https://vercel.com/device' }] },
    { n: 3, text: 'Tell the agent you are done.', commands: [] },
  ]);
  // also accepted: a tag on its own line before the commands, CRLF, text without steps
  const q = parse('WHAT: a\r\nWHY: b\r\nFROM: c\r\n\r\n1) Do it\r\n[Laptop]\r\nbrew install tmux\r\ntmux -V\r\n\r\nNote line\r\n');
  assert.deepEqual(q.steps, [{ n: 1, text: 'Do it Note line', commands: [{ where: 'laptop', command: 'brew install tmux' }, { where: 'laptop', command: 'tmux -V' }] }]);
  assert.deepEqual(parse('just a note').steps, [{ n: 1, text: 'just a note', commands: [] }]);
  assert.deepEqual(parse(''), { what: '', why: '', from: '', steps: [], body: '' });
});

test('create writes YYYY-MM-DD-<topic>.txt; the same topic on the same day updates that file', () => {
  const dir = tmp();
  const a = create({ dir, ...base, steps, now: NOW });
  assert.deepEqual({ file: a.file, updated: a.updated }, { file: '2026-10-16-vercel-login.txt', updated: false });
  assert.equal(fs.statSync(a.path).mode & 0o777, 0o600);
  const b = create({ dir, ...base, topic: 'vercel   LOGIN', what: 'Log in to Vercel again', steps: [], now: NOW });
  assert.deepEqual({ file: b.file, updated: b.updated }, { file: a.file, updated: true });
  assert.deepEqual(fs.readdirSync(dir), ['2026-10-16-vercel-login.txt'], 'no -v2 copy');
  assert.match(fs.readFileSync(a.path, 'utf8'), /^WHAT: Log in to Vercel again\n/);
  const c = create({ dir, ...base, steps, now: new Date(2026, 9, 17, 9, 0) });
  assert.equal(c.file, '2026-10-17-vercel-login.txt', 'a new day is a new file');
  assert.throws(() => create({ dir, ...base, what: ' ' }), /WHAT is required/);
  assert.throws(() => create({ dir, ...base, why: '' }), /WHY is required/);
  assert.throws(() => create({ dir, ...base, from: '' }), /FROM is required/);
});

test('create from a full text body keeps its header and fills missing fields from the arguments', () => {
  const dir = tmp();
  const text = 'WHAT: Pay the invoice\nWHY: The domain expires\n\n1. Open the billing page.\n[browser] https://example.com/billing\n';
  const r = create({ dir, topic: 'pay invoice', text, from: 'task:t1', now: NOW });
  assert.equal(fs.readFileSync(r.path, 'utf8'), 'WHAT: Pay the invoice\nWHY: The domain expires\nFROM: task:t1\n\n1. Open the billing page.\n[browser] https://example.com/billing\n');
  assert.throws(() => create({ dir, topic: 'x', text: '1. only steps\n', from: 'c' }), /WHAT is required/);
});

test('list, find, read and markDone', () => {
  const dir = tmp();
  assert.deepEqual(list({ dir }), []);
  create({ dir, ...base, steps, now: NOW });
  create({ dir, ...base, topic: 'dns record', steps: [], now: new Date(2026, 9, 15, 8, 0) });
  fs.writeFileSync(path.join(dir, 'notes.md'), 'ignored');
  const open = list({ dir });
  assert.deepEqual(open.map((h) => [h.file, h.status, h.date, h.topic]), [
    ['2026-10-15-dns-record.txt', 'open', '2026-10-15', 'dns-record'],
    ['2026-10-16-vercel-login.txt', 'open', '2026-10-16', 'vercel-login'],
  ]);
  assert.equal(open[1].what, base.what);
  assert.equal(open[1].steps.length, 3);

  assert.deepEqual(find({ dir, name: 'vercel login' }), { file: '2026-10-16-vercel-login.txt', status: 'open' });
  assert.deepEqual(find({ dir, name: '2026-10-15-dns-record' }), { file: '2026-10-15-dns-record.txt', status: 'open' });
  for (const bad of ['../secrets/core.env', 'done/x.txt', '.hidden', '', 'a\\b']) assert.equal(find({ dir, name: bad }), null);
  assert.equal(read({ dir, name: 'nope' }), null);
  assert.equal(read({ dir, name: '2026-10-16-vercel-login.txt' }).from, 'chat:abc123');

  const d = markDone({ dir, name: '2026-10-16-vercel-login.txt' });
  assert.equal(d.path, path.join(dir, 'done', '2026-10-16-vercel-login.txt'));
  assert.ok(fs.existsSync(d.path));
  assert.deepEqual(list({ dir }).map((h) => h.file), ['2026-10-15-dns-record.txt']);
  assert.deepEqual(list({ dir, status: 'done' }).map((h) => [h.file, h.status]), [['2026-10-16-vercel-login.txt', 'done']]);
  assert.equal(list({ dir, status: 'all' }).length, 2);
  assert.equal(read({ dir, name: 'vercel-login' }).status, 'done');
  assert.throws(() => markDone({ dir, name: '2026-10-16-vercel-login.txt' }), (e) => e.code === 'HANDOFF_NOT_FOUND');
  assert.throws(() => markDone({ dir, name: '../../x' }), (e) => e.code === 'HANDOFF_NOT_FOUND');
});

// Fake values are built from parts so no secret-shaped literal sits in this repo.
const fake = {
  sk: 'sk-' + 'proj-' + 'Ab1'.repeat(10),
  ghp: 'ghp' + '_' + 'a1B2'.repeat(9),
  pat: 'github' + '_pat_' + '1A'.repeat(15),
  slack: 'xox' + 'b-' + '1234567890-' + 'abcdefghij',
  aws: 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP',
  tg: '1234567890' + ':' + 'AAH'.repeat(11),
  jwt: 'eyJ' + 'hbGciOiJI' + '.' + 'eyJzdWIiOiIx' + '.' + 'c2lnbmF0dXJl',
  b64: 'QUJD'.repeat(8) + '==',
  hex: 'deadbeef'.repeat(5),
};

test('secret guard: refuses common secret shapes', () => {
  const bad = {
    'API key (sk-…)': `curl -H "x-api-key: ${fake.sk}"`,
    'GitHub token': `git clone https://${fake.ghp}@github.com/x/y`,
    'GitHub token (fine-grained)': `use ${fake.pat}`,
    'Slack token': `slack ${fake.slack}`,
    'AWS access key id': `aws configure set id ${fake.aws}`,
    'Telegram bot token': `bot ${fake.tg}`,
    'JSON web token': `cookie ${fake.jwt}`,
    'bearer token': `Authorization: Bearer ${fake.hex}`,
    'KEY= with base64': `[server] export VENICE_API_KEY=${fake.b64}`,
    'TOKEN= with hex': `VERCEL_TOKEN="${fake.hex}"`,
    'token: with value': `api_token: ${fake.hex}`,
    'SECRET= lower case': `client_secret=${fake.hex}`,
    'private key block': '-----BEGIN OPENSSH PRIVATE KEY-----', // scrub-allow: detector fixture
  };
  for (const [name, line] of Object.entries(bad)) {
    assert.equal(findSecrets(`WHAT: x\n${line}`).length, 1, name);
    assert.equal(findSecrets(`WHAT: x\n${line}`)[0].line, 2, name);
  }
  assert.throws(() => assertNoSecrets(`a\n${bad['GitHub token']}`), (e) => {
    assert.ok(e instanceof HandoffSecretError);
    assert.equal(e.code, 'HANDOFF_SECRET');
    assert.match(e.message, /line 2: GitHub token/);
    assert.ok(!e.message.includes(fake.ghp), 'the error never repeats the secret');
    return true;
  });
});

test('secret guard: normal handoff text passes', () => {
  const fine = [
    '[server] 0to1 secret set VERCEL_TOKEN tools',
    '[server] 0to1 secret set TELEGRAM_BOT_TOKEN tools "bot token" "ops"',
    '[laptop] ssh-keygen -t ed25519 -f ~/.ssh/id_deploy',
    '[browser] https://github.com/settings/tokens/new?scopes=repo&description=mission-control',
    '[server] sudo systemctl restart nginx',
    'Paste the API key when the prompt asks. Do not put the key in this file.',
    '[server] export API_KEY=$(cat ~/key.txt)',
    'TOKEN=<your token>',
    'Set PASSWORD: choose one with 20 or more characters',
    'git checkout 4feec83a1b2c3d4e5f60718293a4b5c6d7e8f901',
    'The task id is task-2026-10-16-abcdef.',
  ];
  for (const line of fine) assert.deepEqual(findSecrets(line), [], line);
  assertNoSecrets(render({ ...base, steps }));
});

test('create refuses a secret and writes nothing', () => {
  const dir = tmp();
  assert.throws(() => create({ dir, ...base, steps: [{ text: 'Set the key', commands: [{ where: 'server', command: `export OPENAI_API_KEY=${fake.sk}` }] }], now: NOW }), HandoffSecretError);
  assert.throws(() => create({ dir, topic: 't', text: `WHAT: a\nWHY: b\nFROM: c\n\n1. use ${fake.aws}\n`, now: NOW }), HandoffSecretError);
  assert.equal(fs.existsSync(dir), false);
});

test('toMarkdown puts every command in its own code block', () => {
  const dir = tmp();
  create({ dir, ...base, steps, now: NOW });
  const md = toMarkdown(list({ dir }));
  assert.match(md, /^### Log in to Vercel on the server/);
  assert.match(md, /`2026-10-16-vercel-login\.txt` · from chat:abc123/);
  assert.match(md, /Run on: \*\*server\*\*\n\n {3}```\n {3}vercel login\n {3}```/);
  assert.equal(md.split('```').length - 1, 4);
  assert.equal(toMarkdown([]), '_No open handoffs._');
});
