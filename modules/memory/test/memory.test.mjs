import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeCtx } from '../../../cli/lib/ctx.mjs';
import { slug, buildContext, hookOutput, CONTEXT_MAX_CHARS } from '../lib/roster.mjs';
import { buildSettings, parseFact, formatFact, garden, migrate, listFacts, readIndex, indexTarget, indexStats, INDEX_LIMIT_LINES, INDEX_LIMIT_BYTES } from '../lib/facts.mjs';
import { collectDocs, search } from '../lib/search.mjs';
import { summarizeChats, parseModelReply, renderSummary, redact, parseSince, findChats, SUMMARY_MAX_LINES } from '../lib/summarize.mjs';
import { setup } from '../setup.mjs';
import { doctor } from '../doctor.mjs';
import command from '../cli.mjs';

const HOOK = fileURLToPath(new URL('../hooks/session-start.mjs', import.meta.url));
const quiet = { info() {}, ok() {}, warn() {}, err() {}, step() {}, dim() {} };

function tmpHome() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-memory-'));
  const home = path.join(base, 'home');
  fs.mkdirSync(home, { recursive: true });
  const ctx = makeCtx({ home });
  ctx.log = quiet;
  return { base, home, ctx, claudeDir: path.join(base, 'claude') };
}

function writeFact(dir, base, { name, description = 'd', type = 'project', body = 'body', mtime } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, base);
  fs.writeFileSync(f, formatFact({ name, description, type, body }));
  if (mtime) fs.utimesSync(f, new Date(mtime), new Date(mtime));
  return f;
}

function writeSummary(home, id, { label, summary, updated }) {
  const dir = path.join(home, 'memory', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.md`), `# ${label}\nchat: ${id} | updated: ${updated}\nSummary: ${summary}\nGoal: g\n`);
}

/** A chat folder plus a Claude transcript for it. */
function writeChat({ home, claudeDir }, id, lines, { mtime } = {}) {
  const dir = path.join(home, 'engine', 'chats', id);
  fs.mkdirSync(dir, { recursive: true });
  const tdir = path.join(claudeDir, 'projects', slug(dir));
  fs.mkdirSync(tdir, { recursive: true });
  const file = path.join(tdir, 'session-1.jsonl');
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  if (mtime) fs.utimesSync(file, new Date(mtime), new Date(mtime));
  return { dir, file };
}
const user = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const agent = (text, tool) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }, ...(tool ? [tool] : [])] } });
const REPLY = 'Summary: Set up the deploy pipeline and it works.\nGoal: Ship the site.\nDecisions:\n- Use staging first\nOpen:\n- Add tests\n';

// ---------- settings ----------
test('setup writes the chat and task settings files', async () => {
  const t = tmpHome();
  await setup(t.ctx);
  const chat = JSON.parse(fs.readFileSync(path.join(t.home, 'memory', 'settings-chat.json'), 'utf8'));
  const task = JSON.parse(fs.readFileSync(path.join(t.home, 'memory', 'settings-task.json'), 'utf8'));
  const shared = path.join(t.home, 'memory', 'shared');

  assert.equal(chat.autoMemoryDirectory, shared);
  assert.ok(path.isAbsolute(chat.autoMemoryDirectory));
  assert.equal('autoMemoryDirectory' in task, false, 'task workers keep per-repo memory');

  for (const [kind, s] of [['chat', chat], ['task', task]]) {
    assert.deepEqual(Object.keys(s.hooks), ['SessionStart', 'SubagentStart']);
    assert.match(s.hooks.SubagentStart[0].hooks[0].command, /--event subagent$/);
    const group = s.hooks.SessionStart[0];
    assert.equal(group.matcher, 'startup|resume|clear|compact|fork');
    assert.equal(group.hooks.length, 1);
    assert.equal(group.hooks[0].type, 'command');
    assert.equal(group.hooks[0].timeout, 5);
    // absolute node path (agent terminals can be login shells whose PATH misses node)
    assert.match(group.hooks[0].command, new RegExp(`^"/[^"]*node[^"]*" ".*modules/memory/hooks/session-start\\.mjs" --kind ${kind} --home "`));
    assert.ok(group.hooks[0].command.includes(t.home));
  }
  assert.ok(fs.existsSync(path.join(shared, 'MEMORY.md')));
  assert.ok(fs.existsSync(path.join(t.home, 'memory', 'chats')));

  // idempotent, and memory.shared=false drops only autoMemoryDirectory
  const before = fs.readFileSync(path.join(t.home, 'memory', 'settings-chat.json'), 'utf8');
  await setup(t.ctx);
  assert.equal(fs.readFileSync(path.join(t.home, 'memory', 'settings-chat.json'), 'utf8'), before);
  const off = buildSettings({ home: t.home, app: t.ctx.app, kind: 'chat', shared: false });
  assert.equal('autoMemoryDirectory' in off, false);
  assert.ok(off.hooks.SessionStart);
});

test('doctor passes after setup and flags a stale settings file', async () => {
  const t = tmpHome();
  await setup(t.ctx);
  let rows = await doctor(t.ctx);
  assert.deepEqual(rows.filter((r) => !r.ok).map((r) => r.name), []);
  fs.writeFileSync(path.join(t.home, 'memory', 'settings-chat.json'), '{}');
  rows = await doctor(t.ctx);
  assert.equal(rows.find((r) => r.name === 'memory settings (chat)').ok, false);
});

// ---------- roster + hook ----------
test('roster: newest first, capped, without the current chat; tasks also get the index', () => {
  const t = tmpHome();
  const now = Date.parse('2026-03-10T12:00:00Z');
  writeSummary(t.home, 'aaa', { label: 'Deploy pipeline', summary: 'Pipeline works on staging.', updated: '2026-03-10T10:00:00Z' });
  writeSummary(t.home, 'bbb', { label: 'Landing page', summary: 'Hero section done.', updated: '2026-03-09T12:00:00Z' });
  writeSummary(t.home, 'ccc', { label: 'Old research', summary: 'Compared three vendors.', updated: '2026-03-01T12:00:00Z' });
  writeFact(path.join(t.home, 'memory', 'shared'), 'tone.md', { name: 'Tone' });
  fs.writeFileSync(path.join(t.home, 'memory', 'shared', 'MEMORY.md'), '# Shared memory index\n- [Tone](tone.md) — short answers\n');

  const chat = buildContext({ home: t.home, kind: 'chat', cwd: path.join(t.home, 'engine', 'chats', 'bbb'), roster: 2, now });
  const lines = chat.split('\n');
  assert.match(lines[0], /^Recent chats/);
  assert.match(lines[1], /^- Deploy pipeline \(aaa\) · 2h ago · Pipeline works on staging\. · .*memory\/chats\/aaa\.md$/);
  assert.match(lines[2], /^- Old research \(ccc\) · 9d ago/);
  assert.equal(chat.includes('Landing page'), false, 'the current chat is not listed');
  assert.equal(chat.includes('tone.md'), false, 'chats load MEMORY.md natively');
  assert.match(lines.at(-1), /0to1 memory search/);

  const task = buildContext({ home: t.home, kind: 'task', cwd: '/some/repo', roster: 10, now });
  assert.match(task, /Shared memory index/);
  assert.match(task, /- \[Tone\]\(tone\.md\) — short answers/);
  assert.match(task, /Landing page \(bbb\)/);
  assert.ok(task.indexOf('Shared memory index') < task.indexOf('Recent chats'));

  assert.equal(buildContext({ home: t.home, kind: 'chat', roster: 0, now }), '', 'roster 0 = off');
  assert.deepEqual(hookOutput('x'), { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'x' } });
});

test('roster text stays under the hook context limit', () => {
  const t = tmpHome();
  for (let i = 0; i < 50; i++) writeSummary(t.home, `c${i}`, { label: 'L'.repeat(100), summary: 'S'.repeat(400), updated: '2026-03-10T10:00:00Z' });
  fs.mkdirSync(path.join(t.home, 'memory', 'shared'), { recursive: true });
  fs.writeFileSync(path.join(t.home, 'memory', 'shared', 'MEMORY.md'), Array.from({ length: 150 }, (_, i) => `- [F${i}](f${i}.md) — ${'x'.repeat(80)}`).join('\n'));
  assert.ok(buildContext({ home: t.home, kind: 'task', roster: 50 }).length <= CONTEXT_MAX_CHARS);
});

test('hook script: prints valid SessionStart JSON, is quiet and exits 0 on bad input, skips private folders', () => {
  const t = tmpHome();
  writeSummary(t.home, 'aaa', { label: 'Deploy pipeline', summary: 'Pipeline works.', updated: new Date().toISOString() });
  fs.writeFileSync(path.join(t.home, 'config.json'), JSON.stringify({ memory: { roster: 3 } }));
  const run = (args, input) => spawnSync(process.execPath, [HOOK, ...args], { input, encoding: 'utf8', env: { PATH: process.env.PATH } });

  const ok = run(['--kind', 'chat', '--home', t.home], JSON.stringify({ cwd: '/x', hook_event_name: 'SessionStart', source: 'startup' }));
  assert.equal(ok.status, 0);
  const out = JSON.parse(ok.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(out.hookSpecificOutput.additionalContext, /Deploy pipeline \(aaa\)/);

  const bad = run(['--kind', 'chat', '--home', t.home], 'not json {{{');
  assert.equal(bad.status, 0);
  assert.match(JSON.parse(bad.stdout).hookSpecificOutput.additionalContext, /Recent chats/);

  const none = run(['--kind', 'task', '--home', path.join(t.base, 'does-not-exist')], '{}');
  assert.deepEqual([none.status, none.stdout, none.stderr], [0, '', '']);

  const priv = path.join(t.home, 'engine', 'chats', 'secret1');
  fs.mkdirSync(path.join(t.home, 'private', 'sticky.d'), { recursive: true });
  fs.writeFileSync(path.join(t.home, 'private', 'sticky.d', slug(priv)), 'model\n');
  const p = run(['--kind', 'chat', '--home', t.home], JSON.stringify({ cwd: priv }));
  assert.deepEqual([p.status, p.stdout], [0, '']);
});

// ---------- facts ----------
test('fact files: frontmatter round trip, nested and top-level type', () => {
  const f = parseFact(formatFact({ name: 'Staging: first', description: 'deploy to staging', type: 'feedback', body: 'Why: x' }));
  assert.deepEqual([f.name, f.description, f.type, f.body.trim()], ['Staging: first', 'deploy to staging', 'feedback', 'Why: x']);
  assert.equal(parseFact('---\nname: A\ndescription: B\ntype: user\n---\nbody').type, 'user');
  assert.equal(parseFact('no header').name, '');
  assert.equal(indexTarget('- [A](a-b.md) — hook'), 'a-b.md');
  assert.equal(indexTarget('# heading'), null);
});

// ---------- search ----------
test('search ranks the best match first and covers facts, chats and learnings', () => {
  const t = tmpHome();
  const shared = path.join(t.home, 'memory', 'shared');
  writeFact(shared, 'deploy.md', { name: 'Deploy through staging', description: 'staging before production', body: 'Push to the staging branch. Then ask before production deploy.' });
  writeFact(shared, 'tone.md', { name: 'Answer tone', description: 'short answers', body: 'The user wants short answers. Mention deploy risk in one line.' });
  writeFact(shared, 'bank.md', { name: 'Bank export', description: 'csv location', body: 'Monthly csv files are in the finance folder.' });
  writeSummary(t.home, 'aaa', { label: 'Pipeline chat', summary: 'Built the staging deploy pipeline with rollback.', updated: '2026-03-10T10:00:00Z' });
  fs.writeFileSync(path.join(t.home, 'memory', 'learnings.json'), JSON.stringify([{ title: 'Rollback', text: 'Rollback needs the previous image tag.' }]));

  const docs = collectDocs(t.home);
  assert.deepEqual([...new Set(docs.map((d) => d.kind))].sort(), ['chat', 'fact', 'learning']);

  const hits = search(docs, 'staging deploy');
  assert.equal(path.basename(hits[0].file), 'deploy.md', 'title + body match wins');
  assert.equal(path.basename(hits[1].file), 'aaa.md');
  assert.ok(hits.every((h, i) => i === 0 || hits[i - 1].score >= h.score));
  assert.equal(hits.some((h) => path.basename(h.file) === 'bank.md'), false);
  assert.match(hits[0].snippet, /staging/i);
  assert.ok(path.isAbsolute(hits[0].file));

  assert.equal(search(docs, 'rollback image')[0].kind, 'learning');
  assert.deepEqual(search(docs, 'zzzz'), []);
  assert.deepEqual(search(docs, 'the of and'), []);
  assert.equal(search(docs, 'deploy', { limit: 1 }).length, 1);
});

// ---------- garden ----------
test('garden: dedupes by name, fixes the index, never deletes a fact', () => {
  const t = tmpHome();
  const shared = path.join(t.home, 'memory', 'shared');
  writeFact(shared, 'tone.md', { name: 'Answer tone', description: 'old', mtime: '2026-01-01T00:00:00Z' });
  writeFact(shared, 'tone-new.md', { name: 'answer  TONE', description: 'new', mtime: '2026-02-01T00:00:00Z' });
  writeFact(shared, 'bank.md', { name: 'Bank export', description: 'csv location' });
  writeFact(shared, 'unlisted.md', { name: 'Unlisted', description: 'not in the index yet' });
  fs.writeFileSync(path.join(shared, 'MEMORY.md'), [
    '# Shared memory index', '',
    '- [Answer tone](tone.md) — old',
    '- [Bank export](bank.md) — csv location',
    '- [Bank export again](bank.md) — duplicate line',
    '- [Gone](gone.md) — file was removed',
    'some free text',
  ].join('\n'));

  const r = garden(t.home, { now: new Date('2026-03-01T00:00:00Z') });
  assert.deepEqual(r.duplicates.map((d) => [d.kept, d.moved]), [['tone-new.md', 'tone.md']]);
  assert.deepEqual(listFacts(shared).map((f) => f.base), ['bank.md', 'tone-new.md', 'unlisted.md']);
  const trash = path.join(shared, '.trash');
  assert.ok(fs.existsSync(path.join(trash, fs.readdirSync(trash)[0], 'tone.md')), 'the duplicate is moved, not deleted');

  const lines = readIndex(shared).filter(Boolean);
  assert.equal(lines[0], '# Shared memory index');
  assert.deepEqual(lines.slice(1).map(indexTarget), ['tone-new.md', 'bank.md', 'unlisted.md'], 'one line per fact, none for missing files');
  assert.equal(lines.some((l) => /gone\.md|free text|again/.test(l)), false);
  assert.match(lines[3], /^- \[Unlisted\]\(unlisted\.md\) — not in the index yet$/);

  const again = garden(t.home);
  assert.deepEqual([again.duplicates.length, again.removedLines.length, again.addedLines.length, again.overflow.length], [0, 0, 0, 0]);
});

test('garden keeps the index under the size Claude loads; overflow stays searchable', () => {
  const t = tmpHome();
  const shared = path.join(t.home, 'memory', 'shared');
  for (let i = 0; i < 260; i++) {
    writeFact(shared, `fact-${String(i).padStart(3, '0')}.md`, { name: `Fact ${i}`, description: `about widget${i} ${'detail '.repeat(40)}`, mtime: Date.parse('2026-01-01T00:00:00Z') + i * 60_000 });
  }
  const r = garden(t.home);
  const s = indexStats(shared);
  assert.ok(s.lines <= INDEX_LIMIT_LINES && s.bytes <= INDEX_LIMIT_BYTES, `index is ${s.lines} lines, ${s.bytes} bytes`);
  assert.ok(r.overflow.length > 0);
  const lines = readIndex(shared).filter(Boolean);
  assert.ok(lines.every((l) => l.length <= 220), 'one short line per fact');
  assert.ok(lines.some((l) => l.includes('(fact-259.md)')), 'newest facts stay in the index');
  assert.equal(lines.some((l) => l.includes('(fact-000.md)')), false, 'oldest facts leave first');
  assert.equal(listFacts(shared).length, 260, 'no fact file is removed');
  assert.match(fs.readFileSync(path.join(shared, 'MEMORY-overflow.md'), 'utf8'), /fact-000\.md/);
  assert.equal(path.basename(search(collectDocs(t.home), 'widget0')[0].file), 'fact-000.md');
});

// ---------- migrate ----------
test('migrate copies facts, merges index lines, skips duplicates, is idempotent, leaves sources alone', () => {
  const t = tmpHome();
  const a = path.join(t.base, 'old-a', 'memory');
  const b = path.join(t.base, 'old-b', 'memory');
  writeFact(a, 'tone.md', { name: 'Answer tone', description: 'short answers' });
  writeFact(a, 'bank.md', { name: 'Bank export', description: 'csv location' });
  fs.writeFileSync(path.join(a, 'MEMORY.md'), '- [Answer tone](tone.md) — keep answers short\n- [Bank export](bank.md) — where the csv files are\n');
  writeFact(b, 'tone.md', { name: 'Deploy rule', description: 'same file name, other fact' });
  writeFact(b, 'answer-tone-copy.md', { name: 'answer tone', description: 'same name as in a' });
  const snapshot = (dir) => fs.readdirSync(dir).sort().map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')]);
  const before = [snapshot(a), snapshot(b)];

  const shared = path.join(t.home, 'memory', 'shared');
  const r1 = migrate(t.home, [a, b, path.join(t.base, 'nope')]);
  assert.deepEqual(r1.copied.map((c) => c.to), ['bank.md', 'tone.md', 'tone-2.md']);
  assert.equal(r1.skipped.length, 1);
  assert.equal(r1.missing.length, 1);
  assert.deepEqual(listFacts(shared).map((f) => f.name).sort(), ['Answer tone', 'Bank export', 'Deploy rule']);
  const lines = readIndex(shared).filter(Boolean);
  assert.ok(lines.includes('- [Answer tone](tone.md) — keep answers short'), 'the source index line is kept');
  assert.ok(lines.includes('- [Deploy rule](tone-2.md) — same file name, other fact'));
  assert.equal(lines.filter((l) => indexTarget(l)).length, 3);

  const index1 = fs.readFileSync(path.join(shared, 'MEMORY.md'), 'utf8');
  const r2 = migrate(t.home, [a, b]);
  assert.equal(r2.copied.length, 0);
  assert.equal(r2.skipped.length, 4);
  assert.equal(fs.readFileSync(path.join(shared, 'MEMORY.md'), 'utf8'), index1);
  assert.equal(listFacts(shared).length, 3);
  assert.deepEqual([snapshot(a), snapshot(b)], before, 'sources are unchanged');
});

test('cli: migrate --from-claude finds per-folder memory dirs, list and search print results', async () => {
  const t = tmpHome();
  writeFact(path.join(t.claudeDir, 'projects', '-some-folder', 'memory'), 'tone.md', { name: 'Answer tone', description: 'short answers' });
  writeFact(path.join(t.home, 'private', 'claude', 'projects', '-x', 'memory'), 'p.md', { name: 'Private fact' });
  assert.equal(await command.run(['migrate', '--from-claude'], t.ctx, { claudeDir: t.claudeDir }), 0);
  assert.deepEqual(listFacts(path.join(t.home, 'memory', 'shared')).map((f) => f.name), ['Answer tone']);

  const printed = [];
  const orig = console.log;
  console.log = (...a) => printed.push(a.join(' '));
  try {
    assert.equal(await command.run(['search', 'tone', '--json'], t.ctx), 0);
    assert.equal(await command.run(['list', '--json'], t.ctx), 0);
  } finally {
    console.log = orig;
  }
  assert.equal(path.basename(JSON.parse(printed[0])[0].file), 'tone.md');
  assert.equal(JSON.parse(printed[1]).facts.length, 1);
  assert.equal(await command.run(['search'], t.ctx), 2);
  assert.equal(await command.run(['migrate'], t.ctx), 2);
});

// ---------- summarizer ----------
test('summarizer writes a short summary file and skips unchanged chats on the next run', async () => {
  const t = tmpHome();
  const mtime = Date.parse('2026-03-10T10:00:00Z');
  writeChat(t, 'chat1', [
    user('Please set up the deploy pipeline. API_TOKEN=abc123secretvalue'),
    { type: 'user', isMeta: true, message: { role: 'user', content: 'meta line' } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'tool output' }] } },
    agent('Done. The pipeline works.', { type: 'tool_use', name: 'Write', input: { file_path: '/repo/deploy.yml' } }),
  ], { mtime });
  const calls = [];
  const callModel = async (prompt, o) => { calls.push({ prompt, ...o }); return REPLY; };

  const r1 = await summarizeChats(t.ctx.paths, { callModel, model: 'haiku', labels: { chat1: 'Deploy pipeline' }, claudeDir: t.claudeDir });
  assert.deepEqual(r1.written.map((w) => w.id), ['chat1']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'haiku');
  assert.match(calls[0].prompt, /USER: Please set up the deploy pipeline/);
  assert.match(calls[0].prompt, /AGENT: Done\. The pipeline works\./);
  assert.equal(/abc123secretvalue|meta line|tool output/.test(calls[0].prompt), false, 'secrets, meta lines and tool output are not sent');

  const file = path.join(t.home, 'memory', 'chats', 'chat1.md');
  const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  assert.ok(lines.length <= SUMMARY_MAX_LINES);
  assert.deepEqual(lines, [
    '# Deploy pipeline', 'chat: chat1 | updated: 2026-03-10T10:00:00.000Z',
    'Summary: Set up the deploy pipeline and it works.', 'Goal: Ship the site.',
    'Decisions:', '- Use staging first', 'Open:', '- Add tests', 'Files:', '- /repo/deploy.yml',
  ]);
  assert.match(buildContext({ home: t.home, kind: 'chat', now: mtime + 7_200_000 }), /Deploy pipeline \(chat1\) · 2h ago · Set up the deploy pipeline and it works\./);

  const r2 = await summarizeChats(t.ctx.paths, { callModel, claudeDir: t.claudeDir });
  assert.deepEqual([r2.written.length, r2.unchanged, calls.length], [0, 1, 1]);

  fs.utimesSync(path.join(t.claudeDir, 'projects', slug(path.join(t.home, 'engine', 'chats', 'chat1')), 'session-1.jsonl'), new Date(mtime + 60_000), new Date(mtime + 60_000));
  const r3 = await summarizeChats(t.ctx.paths, { callModel, claudeDir: t.claudeDir });
  assert.deepEqual([r3.written.length, calls.length], [1, 2], 'a changed transcript is summarized again');

  const r4 = await summarizeChats(t.ctx.paths, { callModel, claudeDir: t.claudeDir, since: mtime - 1000 });
  assert.equal(r4.written.length, 1, '--since takes chats active after that time');
  const dry = await summarizeChats(t.ctx.paths, { dryRun: true, all: true, claudeDir: t.claudeDir });
  assert.deepEqual(dry.written, [{ id: 'chat1', dryRun: true }]);
});

test('summarizer never reads or sends private chats', async () => {
  const t = tmpHome();
  writeChat(t, 'open1', [user('public question'), agent('public answer')]);
  // 1. pinned private: marker in private/sticky.d, and (worst case) a transcript in the normal Claude dir too
  const pinned = writeChat(t, 'pinned1', [user('PRIVATE-PINNED text'), agent('PRIVATE-PINNED answer')]);
  fs.mkdirSync(path.join(t.home, 'private', 'sticky.d'), { recursive: true });
  fs.writeFileSync(path.join(t.home, 'private', 'sticky.d', slug(pinned.dir)), 'some-model\n');
  // 2. a chat with a private transcript folder, no marker
  const mixed = writeChat(t, 'mixed1', [user('PRIVATE-MIXED text'), agent('x')]);
  const privT = path.join(t.home, 'private', 'claude', 'projects', slug(mixed.dir));
  fs.mkdirSync(privT, { recursive: true });
  fs.writeFileSync(path.join(privT, 's.jsonl'), JSON.stringify(user('PRIVATE-STORE text')) + '\n');
  // 3. a summary written before the chat turned private must go away
  writeSummary(t.home, 'pinned1', { label: 'old', summary: 'old summary', updated: '2026-01-01T00:00:00Z' });

  const prompts = [];
  const callModel = async (prompt, o) => { prompts.push(prompt); return `Summary: about ${o.chatId}\nGoal: g\n`; };
  const r = await summarizeChats(t.ctx.paths, { callModel, claudeDir: t.claudeDir, all: true });

  assert.deepEqual(r.written.map((w) => w.id), ['open1']);
  assert.deepEqual(r.skipped.map((s) => [s.id, s.reason]).sort(), [['mixed1', 'private'], ['pinned1', 'private']]);
  assert.equal(prompts.length, 1);
  assert.equal(prompts.some((p) => p.includes('PRIVATE')), false, 'no private text reaches the model');
  assert.deepEqual(fs.readdirSync(path.join(t.home, 'memory', 'chats')), ['open1.md']);
  assert.deepEqual(findChats(t.ctx.paths, { claudeDir: t.claudeDir }).chats.map((c) => c.id), ['open1']);

  // The private Claude config dir itself is never a source.
  const viaPrivate = await summarizeChats(t.ctx.paths, { callModel, claudeDir: path.join(t.home, 'private', 'claude'), all: true });
  assert.deepEqual([viaPrivate.written.length, prompts.length], [0, 1]);
});

test('summarizer keeps the old file when the model fails or replies with junk', async () => {
  const t = tmpHome();
  writeChat(t, 'chat1', [user('hello'), agent('hi')]);
  const junk = await summarizeChats(t.ctx.paths, { callModel: async () => 'I cannot help with that.', claudeDir: t.claudeDir });
  assert.equal(junk.failed.length, 1);
  const boom = await summarizeChats(t.ctx.paths, { callModel: async () => { throw new Error('model down'); }, claudeDir: t.claudeDir });
  assert.match(boom.failed[0].error, /model down/);
  assert.equal(fs.existsSync(path.join(t.home, 'memory', 'chats', 'chat1.md')), false);
  const ok = await summarizeChats(t.ctx.paths, { callModel: async () => REPLY, claudeDir: t.claudeDir });
  assert.equal(ok.written.length, 1, 'a failed chat is tried again on the next run');
});

test('summary helpers: reply parsing, line limit, redaction, --since', () => {
  const p = parseModelReply('```\nSummary: s\nGoal: g\nDecisions:\n- a\n- b\n- c\n- d\nOpen:\n- none\nExtra chatter\n```');
  assert.deepEqual(p, { summary: 's', goal: 'g', decisions: ['a', 'b', 'c'], open: [] });
  assert.equal(parseModelReply('nothing useful'), null);
  const text = renderSummary({ id: 'x', label: 'L', updated: 'u', parsed: { summary: 's', goal: 'g', decisions: ['a', 'b', 'c'], open: ['o1', 'o2'] }, files: ['/a', '/b', '/c'] });
  assert.ok(text.trimEnd().split('\n').length <= SUMMARY_MAX_LINES);
  assert.match(text, /- \/b\n- \/c\n$/);
  assert.equal(redact('token sk-abcdefghijklmnopqrstuvwx and MY_API_KEY=hunter2hunter2'), 'token [key removed] and MY_API_KEY=[removed]');
  assert.equal(parseSince('24h', 100_000_000), 100_000_000 - 86_400_000);
  assert.equal(parseSince('2026-01-31'), Date.parse('2026-01-31'));
  assert.equal(parseSince(undefined), null);
  assert.throws(() => parseSince('soon'), /--since/);
});

test('cli: garden summarizes with the injected model, then tidies the index', async () => {
  const t = tmpHome();
  await setup(t.ctx);
  writeChat(t, 'chat1', [user('hello'), agent('hi')]);
  writeFact(path.join(t.home, 'memory', 'shared'), 'tone.md', { name: 'Answer tone', description: 'short answers' });
  let model = null;
  const deps = { callModel: async (_p, o) => { model = o.model; return REPLY; }, labels: {}, claudeDir: t.claudeDir };
  t.ctx.set('memory.summarize', 'tiny-model');
  assert.equal(await command.run(['garden'], t.ctx, deps), 0);
  assert.equal(model, 'tiny-model');
  assert.ok(fs.existsSync(path.join(t.home, 'memory', 'chats', 'chat1.md')));
  assert.ok(readIndex(path.join(t.home, 'memory', 'shared')).includes('- [Answer tone](tone.md) — short answers'));
  assert.ok(JSON.parse(fs.readFileSync(path.join(t.home, 'state', 'memory-summarize.json'), 'utf8')).lastRun);
});


test('subagent hook: subagents get the shared index even in a chat (they never load auto memory)', async () => {
  const { buildContext, hookOutput } = await import('../lib/roster.mjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-mem-sub-'));
  fs.mkdirSync(path.join(home, 'memory', 'shared'), { recursive: true });
  fs.writeFileSync(path.join(home, 'memory', 'shared', 'MEMORY.md'), '- [Codeword](codeword.md) — PELICAN-7\n');
  const chatCwd = path.join(home, 'engine', 'chats', 'c1');
  assert.doesNotMatch(buildContext({ home, kind: 'chat', cwd: chatCwd }), /PELICAN-7/, 'main chat session: Claude loads the index itself');
  assert.match(buildContext({ home, kind: 'chat', cwd: chatCwd, subagent: true }), /PELICAN-7/);
  assert.equal(hookOutput('x', 'SubagentStart').hookSpecificOutput.hookEventName, 'SubagentStart');
});
