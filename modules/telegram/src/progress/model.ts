import { escapeHtml, redact } from '../format.js';
export type Step = { icon: '✓'|'●'|'✗'; text: string; id?: string };
export type Progress = { running: boolean; startedAt: number|null; steps: Step[]; todos: {text:string;status:'pending'|'in_progress'|'completed'}[]; finalText: string|null; lastText: string|null; turnEnded: boolean };
export const emptyProgress = (): Progress => ({ running: false, startedAt: null, steps: [], todos: [], finalText: null, lastText: null, turnEnded: false });
const short = (name: string, input: any): string => {
  const v = input?.command ?? input?.file_path ?? input?.path ?? input?.pattern ?? input?.url ?? input?.description ?? '';
  const s = redact(String(v)).replace(/\s+/g, ' '); // redact BEFORE truncation: a cut secret no longer matches
  return `${name}${s ? ': ' + (s.length > 60 ? s.slice(0, 59) + '…' : s) : ''}`;
};
const INTERRUPT = '[Request interrupted by user';
/** True for the user line Claude Code writes when a turn is interrupted (string or text-part content). */
export function isInterruptMarker(l: any): boolean {
  if (l?.type !== 'user') return false;
  const c = l?.message?.content;
  if (typeof c === 'string') return c.startsWith(INTERRUPT);
  return Array.isArray(c) && c.some((x: any) => x?.type === 'text' && typeof x.text === 'string' && x.text.startsWith(INTERRUPT));
}
export function applyLine(p0: Progress, l: any, now: number): Progress {
  const p: Progress = { ...p0, steps: [...p0.steps], todos: [...p0.todos] };
  // Meta, sidechain and compaction lines are not part of the main turn flow.
  if (l?.isMeta === true || l?.isSidechain === true || l?.isCompactSummary === true) return p;
  if (l?.type === 'system' && (l.subtype === 'stop_hook_summary' || l.subtype === 'turn_duration')) return { ...p, turnEnded: true, running: false };
  const content = l?.message?.content;
  if (l?.type === 'user') {
    // Esc in Claude Code writes "[Request interrupted by user…]" as a user line: that ends the turn.
    if (isInterruptMarker(l)) return { ...p, turnEnded: true, running: false };
    if (typeof content === 'string' || (Array.isArray(content) && content.some((c: any) => c.type === 'text'))) return { ...emptyProgress(), running: true, startedAt: now, todos: p.todos };
    for (const c of Array.isArray(content) ? content : []) {
      if (c.type === 'tool_result') p.steps = p.steps.map(s => s.id === c.tool_use_id ? { ...s, icon: c.is_error ? '✗' : '✓' } : s);
    }
    return p;
  }
  if (l?.type === 'assistant' && Array.isArray(content)) {
    let text: string | null = null;
    for (const c of content) {
      if (c.type === 'tool_use') {
        if (c.name === 'TodoWrite' && Array.isArray(c.input?.todos)) p.todos = c.input.todos.map((t: any) => ({ text: redact(String(t.content ?? t.text ?? '')), status: t.status }));
        else p.steps.push({ icon: '●', text: short(c.name, c.input), id: c.id });
      }
      if (c.type === 'text' && c.text?.trim()) { text = c.text; p.lastText = c.text; }
    }
    // Only an end_turn line carries the final answer; tool_use narration stays in lastText.
    if (l.message?.stop_reason === 'end_turn') p.finalText = text ?? p.lastText;
    p.steps = p.steps.slice(-5); p.running = true; p.turnEnded = false; p.startedAt ??= now;
  }
  return p;
}
const fmt = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`);
export function renderCard(p: Progress, m: { model?: string; costUsd?: number; elapsedS: number }): string {
  const head = `${p.running ? '⚙️ <b>Working</b>' : p.turnEnded ? '✅ <b>Turn done</b>' : '⏸ <b>Idle</b>'} · ${fmt(m.elapsedS)}${m.model ? ' · ' + escapeHtml(m.model) : ''}${m.costUsd != null ? ' · $' + m.costUsd.toFixed(2) : ''}`;
  const steps = p.steps.map(s => `${s.icon} ${escapeHtml(s.text)}`).join('\n');
  const todos = p.todos.map(t => `${t.status === 'completed' ? '☑' : t.status === 'in_progress' ? '▶' : '☐'} ${escapeHtml(t.text)}`).join('\n');
  const out = [head, steps, todos && `<b>Todo</b>\n${todos}`].filter(Boolean).join('\n\n');
  return out.length <= 1500 ? out : out.slice(0, 1499) + '…';
}
