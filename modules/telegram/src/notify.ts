import type { Store, SessionRow } from './store.js';
import type { TelegramPort } from './telegram/port.js';
import { escapeHtml, redact, statusEmoji, type SessionStatus } from './format.js';

const NOTIFY: SessionStatus[] = ['done', 'failed', 'needs_you'];
const ORDER: SessionStatus[] = ['needs_you', 'running', 'failed', 'idle', 'done'];
const MAX_ROWS = 30;
const MAX_CHARS = 4000;

export function projectLabel(project: string): string {
  if (project.startsWith('repo:')) return project.slice(5).replace(/\/+$/, '').split('/').pop() || project;
  if (project.startsWith('agent:')) return 'agent';
  if (project === 'chats') return 'chat';
  return project;
}

export class Notifier {
  constructor(private deps: {
    store: Store; port: TelegramPort; ownerId: number;
    groupId: number | null; controlThreadId: number | null; onError?: (e: unknown) => void;
  }) {}

  private link(row: SessionRow): string {
    const text = escapeHtml(redact(row.title));
    const { groupId } = this.deps;
    if (groupId == null || row.topicId == null) return text;
    return `<a href="https://t.me/c/${String(groupId).replace(/^-100/, '')}/${row.topicId}">${text}</a>`;
  }

  private line(row: SessionRow): string {
    return `${statusEmoji(row.status)} ${escapeHtml(projectLabel(row.project))} · ${this.link(row)}`;
  }

  async onStatusChange(prev: SessionStatus | undefined, row: SessionRow): Promise<void> {
    if (prev === row.status || !NOTIFY.includes(row.status)) return;
    const { store, port, ownerId } = this.deps;
    const recipients = new Set<number>([ownerId]);
    for (const u of store.users()) {
      if (u.userId === ownerId) continue;
      const matching = store.rolesOf(u.userId).filter(r => r.project === row.project || r.project === '*');
      if (matching.length === 0) continue;
      if (row.status === 'needs_you' && matching.every(r => r.role === 'viewer')) continue;
      recipients.add(u.userId);
    }
    const html = this.line(row);
    for (const id of recipients) {
      try { await port.send(id, html); } catch (e) { this.deps.onError?.(e); }
    }
  }

  renderBoard(rows: SessionRow[]): string {
    if (rows.length === 0) return 'No sessions yet.';
    const sorted = [...rows].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
    const lines: string[] = [];
    let total = 0;
    for (const r of sorted.slice(0, MAX_ROWS)) {
      const l = this.line(r);
      if (total + l.length + 1 > MAX_CHARS) break;
      lines.push(l); total += l.length + 1;
    }
    if (lines.length < sorted.length) lines.push(`+${sorted.length - lines.length} more`);
    return lines.join('\n');
  }

  async updateBoard(): Promise<void> {
    const { store, port, groupId, controlThreadId } = this.deps;
    if (groupId == null || controlThreadId == null) return;
    try {
      const html = this.renderBoard(store.listSessions());
      const create = async () => {
        const id = await port.send(groupId, html, { threadId: controlThreadId });
        await port.pin(groupId, id);
        store.setKv('board:msg', String(id));
        store.setKv('board:html', html);
      };
      const existing = Number(store.getKv('board:msg'));
      if (!Number.isInteger(existing) || existing <= 0) return await create();
      if (store.getKv('board:html') === html) return; // edit budget: unchanged board costs no API call
      try { await port.edit(groupId, existing, html); store.setKv('board:html', html); }
      catch (e) {
        const d = (e as { description?: string })?.description ?? (e as Error)?.message ?? '';
        if (/message to edit not found/i.test(d)) return await create();
        throw e;
      }
    } catch (e) { this.deps.onError?.(e); }
  }
}
