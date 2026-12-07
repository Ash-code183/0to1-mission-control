import { describe, it, expect } from 'vitest'; import { readFileSync, writeFileSync, appendFileSync, mkdtempSync } from 'node:fs'; import { join } from 'node:path'; import { tmpdir } from 'node:os';
import { transcriptPath, readNew } from '../src/progress/transcript.js'; import { emptyProgress, applyLine, renderCard } from '../src/progress/model.js';
describe('transcript', () => {
  it('maps cwd to project dir', () => { expect(transcriptPath('/h/.claude/projects', '/srv/u/.0to1/engine/chats/c2MadBkn_L8z', 's1')).toBe('/h/.claude/projects/-srv-u--0to1-engine-chats-c2MadBkn-L8z/s1.jsonl'); });
  it('reads only complete new lines', () => {
    const d = mkdtempSync(join(tmpdir(), 'og')); const f = join(d, 'x.jsonl'); writeFileSync(f, '{"a":1}\n{"b":');
    let r = readNew(f, 0); expect(r.lines).toEqual([{ a: 1 }]); appendFileSync(f, '2}\n'); r = readNew(f, r.offset); expect(r.lines).toEqual([{ b: 2 }]);
    expect(readNew(join(d, 'missing'), 7)).toEqual({ lines: [], offset: 7 });
  });
});
describe('progress model', () => {
  const lines = readFileSync('test/fixtures/turn.jsonl', 'utf8').trim().split('\n').map(l => JSON.parse(l));
  it('builds steps, todos, final text, turn end', () => {
    const p = lines.reduce((acc, l) => applyLine(acc, l, 1000), emptyProgress());
    expect(p.steps[0]).toMatchObject({ icon: '✓', text: 'Bash: npm test' });
    expect(p.todos).toEqual([{ text: 'Fix <bug>', status: 'in_progress' }, { text: 'Ship', status: 'pending' }]);
    expect(p.finalText).toBe('All tests pass & done.'); expect(p.turnEnded).toBe(true); expect(p.running).toBe(false);
  });
  it('renders escaped card', () => {
    const p = lines.reduce((acc, l) => applyLine(acc, l, 1000), emptyProgress());
    const html = renderCard(p, { model: 'opus', costUsd: 0.18, elapsedS: 72 });
    expect(html).toContain('Fix &lt;bug&gt;'); expect(html).toContain('1m12s'); expect(html).toContain('$0.18'); expect(html.length).toBeLessThanOrEqual(1500);
  });
});

describe('progress fixes round 1', () => {
  const base = readFileSync('test/fixtures/turn.jsonl', 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const run = (ls: any[]) => ls.reduce((acc, l) => applyLine(acc, l, 1000), emptyProgress());
  const meta = { type: 'user', isMeta: true, message: { role: 'user', content: '<system-reminder>hook</system-reminder>' } };
  const endTurn = (content: any[]) => ({ type: 'assistant', message: { stop_reason: 'end_turn', content } });
  const toolUse = (content: any[]) => ({ type: 'assistant', message: { stop_reason: 'tool_use', content } });

  it('isMeta line mid-turn keeps steps', () => {
    const mid = [base[0], base[1], meta, base[2]];
    const p = run(mid);
    expect(p.steps).toMatchObject([{ icon: '✓', text: 'Bash: npm test' }]);
    expect(p.startedAt).toBe(1000);
  });
  it('isMeta line after turn end keeps turnEnded and running=false', () => {
    const p = run([...base, meta]);
    expect(p.turnEnded).toBe(true); expect(p.running).toBe(false);
    expect(p.steps.length).toBe(1);
  });
  it('sidechain and compact-summary user lines are ignored', () => {
    const p = run([...base, { ...meta, isMeta: false, isSidechain: true }, { type: 'user', isCompactSummary: true, message: { content: 'summary' } }]);
    expect(p.turnEnded).toBe(true); expect(p.steps.length).toBe(1);
  });
  it('narration with stop_reason tool_use is not finalText until end', () => {
    const p1 = run([base[0], toolUse([{ type: 'text', text: 'Let me check.' }])]);
    expect(p1.finalText).toBeNull(); expect(p1.lastText).toBe('Let me check.');
    const p2 = run([base[0], toolUse([{ type: 'text', text: 'Let me check.' }]), endTurn([{ type: 'text', text: 'Done.' }])]);
    expect(p2.finalText).toBe('Done.');
  });
  it('thinking-only end_turn falls back to lastText', () => {
    const p = run([base[0], toolUse([{ type: 'text', text: 'Summary text' }]), endTurn([{ type: 'thinking', thinking: 'hm' }])]);
    expect(p.finalText).toBe('Summary text');
  });
  it('turn_duration then stop_hook_summary is idempotent', () => {
    const a = run([...base, { type: 'system', subtype: 'turn_duration' }]);
    const b = run([...base, { type: 'system', subtype: 'turn_duration' }, { type: 'system', subtype: 'stop_hook_summary' }]);
    expect(b).toEqual(a);
    expect(a.turnEnded).toBe(true); expect(a.running).toBe(false);
  });
});

describe('readNew truncation', () => {
  it('restarts from 0 when the file shrank below offset', () => {
    const d = mkdtempSync(join(tmpdir(), 'og')); const f = join(d, 'y.jsonl');
    writeFileSync(f, '{"a":1}\n{"b":2}\n'); const r1 = readNew(f, 0);
    writeFileSync(f, '{"c":3}\n');
    const r2 = readNew(f, r1.offset + 100);
    expect(r2.lines).toEqual([{ c: 3 }]); expect(r2.offset).toBe(Buffer.byteLength('{"c":3}\n'));
  });
});

describe('interrupt marker (task 13 fix round 1)', () => {
  const start = { type: 'user', message: { role: 'user', content: 'go' } };
  const tool = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'sleep 99' } }] } };
  it('ends the turn instead of starting a new one (string and text-part forms)', () => {
    for (const content of ['[Request interrupted by user]', [{ type: 'text', text: '[Request interrupted by user for tool use]' }]]) {
      const p = [start, tool, { type: 'user', message: { role: 'user', content } }].reduce((a, l) => applyLine(a, l, 5), emptyProgress());
      expect(p).toMatchObject({ running: false, turnEnded: true, startedAt: 5 });
      expect(p.steps).toHaveLength(1);
    }
  });
  it('readNewLines reports byte ranges per line', async () => {
    const { readNewLines } = await import('../src/progress/transcript.js');
    const d = mkdtempSync(join(tmpdir(), 'og')); const f = join(d, 'x.jsonl'); writeFileSync(f, '{"a":1}\nbad\n{"é":2}\n{"c":');
    const r = readNewLines(f, 0);
    expect(r.lines.map(l => [l.v, l.start, l.end])).toEqual([[{ a: 1 }, 0, 8], [{ 'é': 2 }, 12, 21]]);
    expect(r.offset).toBe(21);
  });
});

describe('progress redaction (FAKE secrets)', () => {
  it('redacts tool input before truncation and redacts todo text', () => {
    // the secret starts at char 50, so truncating to 60 first would leave an unredacted prefix
    const cmd = `${'echo x '.repeat(7)}a sk-${'ant'}-oat01-FAKEFAKEFAKEFAKEFAKEFAKE0000 && more`;
    let p = applyLine(emptyProgress(), { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: cmd } }] } }, 1);
    p = applyLine(p, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'TodoWrite', input: { todos: [{ content: 'rotate ghp_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE00', status: 'pending' }] } }] } }, 1);
    expect(p.steps[0].text).not.toMatch(/sk-ant|FAKEFAKE/);
    expect(p.todos[0].text).toBe('rotate [redacted]');
    expect(renderCard(p, { elapsedS: 0 })).not.toMatch(/sk-ant|ghp_/);
  });
});
