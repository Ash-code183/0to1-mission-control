export type SessionStatus = 'running' | 'idle' | 'needs_you' | 'done' | 'failed';
const EMOJI: Record<SessionStatus, string> = { running: '🟢', idle: '⏸', needs_you: '⏳', done: '✅', failed: '❌' };
export const statusEmoji = (s: SessionStatus) => EMOJI[s];
export function escapeHtml(s: string): string { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
const SECRET_RES = [/sk-ant-[A-Za-z0-9_-]{20,}/g, /crsr_[A-Za-z0-9]{20,}/g, /(?<!\d)\d{8,10}:AA[A-Za-z0-9_-]{30,}/g, /rsk_[A-Za-z0-9]{20,}/g, /gh[pousr]_[A-Za-z0-9]{30,}/g, /CG-[A-Za-z0-9]{20,}/g, /xox[bpa]-[A-Za-z0-9-]{20,}/g,
  /sk-(?:or|proj)-[A-Za-z0-9_-]{20,}/g, /AKIA[0-9A-Z]{16}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, /Bearer [A-Za-z0-9._~+/-]{20,}=*/g];
export function redact(s: string): string { return SECRET_RES.reduce((acc, re) => acc.replace(re, '[redacted]'), s); }
function safeCut(s: string, max: number): number {
  let cut = max; const amp = s.lastIndexOf('&', cut - 1);
  if (amp !== -1 && amp > cut - 8 && s.indexOf(';', amp) >= cut) cut = amp;
  return cut > 0 ? cut : max;
}
export function splitMessage(s: string, max = 4096): string[] {
  if (s.length <= max) return [s];
  const out: string[] = []; let rest = s;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut <= 0) { cut = safeCut(rest, max); out.push(rest.slice(0, cut)); rest = rest.slice(cut); continue; }
    out.push(rest.slice(0, cut)); rest = rest.slice(cut + 1);
  }
  if (rest.length) out.push(rest);
  return out;
}
export function topicTitle(status: SessionStatus, project: string, title: string): string {
  // An empty project means the title is the whole name (chats: the topic is named exactly like the chat).
  const t = redact(project ? `${statusEmoji(status)} ${project} · ${title}` : `${statusEmoji(status)} ${title}`).replace(/\s+/g, ' ').trim();
  return t.length <= 128 ? t : t.slice(0, 127) + '…';
}
