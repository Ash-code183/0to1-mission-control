// Alerts: tell the human once per problem.
//   check turns bad        → one "problem" alert
//   still bad after 24 h   → one "still a problem" alert (and again every 24 h)
//   check is good again    → one "fixed" alert
// State lives in <home>/state/alerts.json. Channels: Telegram (when a bot token and the owner id
// are set) and, for critical problems, always a handoff file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as handoffs from '../../handoffs/lib/handoffs.mjs';

const HOUR = 3600 * 1000;
export const REALERT_MS = 24 * HOUR;
const FORGET_MS = 7 * 24 * HOUR; // drop state of a check that no longer exists
const TELEGRAM_MAX = 3900; // Telegram allows 4096 characters

export const stateFile = (ctx) => path.join(ctx.paths.state, 'alerts.json');

export function loadState(file) {
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    return doc && typeof doc === 'object' && doc.checks && typeof doc.checks === 'object' ? doc : { version: 1, checks: {} };
  } catch {
    return { version: 1, checks: {} }; // missing or damaged → start clean (worst case: one repeated alert)
  }
}

export function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Pure. Compare one pass of results with the stored state.
 * → { events: [{ type: 'problem' | 'reminder' | 'recovered', id, severity, message, fix, since, handoff }], state }
 * The returned state already counts every event as delivered; `confirm()` below undoes that for
 * events that could not be delivered, so they are tried again on the next pass.
 */
export function decide(results, prev, now = Date.now(), { realertMs = REALERT_MS } = {}) {
  const state = { version: 1, checks: {} };
  const events = [];
  const seen = new Set();
  for (const r of results) {
    seen.add(r.id);
    const old = prev.checks?.[r.id];
    if (r.skipped) { if (old) state.checks[r.id] = old; continue; }
    if (!r.ok) {
      const entry = { severity: r.severity, message: r.message, fix: r.fix ?? null, since: old?.since ?? now, lastAlertAt: old?.lastAlertAt ?? null, lastSeenAt: now, handoff: old?.handoff ?? null };
      if (!old || entry.lastAlertAt === null) {
        events.push({ type: 'problem', id: r.id, severity: r.severity, message: r.message, fix: r.fix ?? null, since: entry.since, handoff: entry.handoff });
        entry.lastAlertAt = now;
      } else if (now - entry.lastAlertAt >= realertMs) {
        events.push({ type: 'reminder', id: r.id, severity: r.severity, message: r.message, fix: r.fix ?? null, since: entry.since, handoff: entry.handoff });
        entry.lastAlertAt = now;
      }
      state.checks[r.id] = entry;
    } else if (old) {
      // Only say "fixed" for a problem the human was told about.
      if (old.lastAlertAt !== null) events.push({ type: 'recovered', id: r.id, severity: old.severity, message: r.message, fix: null, since: old.since, handoff: old.handoff ?? null });
    }
  }
  // A check that was not in this pass (its module was turned off, for example) keeps its state
  // for a week, then it is forgotten.
  for (const [id, old] of Object.entries(prev.checks ?? {})) {
    if (!seen.has(id) && now - (old.lastSeenAt ?? old.since ?? 0) < FORGET_MS) state.checks[id] = old;
  }
  return { events, state };
}

/** Put back "not delivered yet" for events that reached no channel, so the next pass repeats them. */
export function confirm(state, prev, events, delivered) {
  if (delivered) return state;
  for (const e of events) {
    if (e.type === 'recovered') { if (prev.checks?.[e.id]) state.checks[e.id] = prev.checks[e.id]; } // say "fixed" next time
    else if (state.checks[e.id]) state.checks[e.id].lastAlertAt = prev.checks?.[e.id]?.lastAlertAt ?? null;
  }
  return state;
}

// ── text ─────────────────────────────────────────────────────────────────────────────────────────
export function durationText(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 && h < 10 ? `${h} h ${min % 60} min` : `${h} h`;
  return `${Math.floor(h / 24)} days`;
}

/** One event as short plain text. No markup, so no character needs escaping. */
export function formatEvent(e, now = Date.now()) {
  if (e.type === 'recovered') return `FIXED: ${e.message}\nIt was a problem for ${durationText(now - e.since)}.`;
  const head = e.type === 'reminder' ? `STILL A PROBLEM (for ${durationText(now - e.since)})` : e.severity === 'critical' ? 'CRITICAL' : 'PROBLEM';
  const lines = [`${head}: ${e.message}`];
  if (e.fix) lines.push(`Fix: ${e.fix}`);
  if (e.handoff) lines.push(`Steps: 0to1 handoff show ${e.handoff}`);
  return lines.join('\n');
}

/** All events of one pass as one message. */
export function formatMessage(events, { host = os.hostname(), now = Date.now() } = {}) {
  const order = { problem: 0, reminder: 1, recovered: 2 };
  const sorted = [...events].sort((a, b) => (a.severity === 'critical' ? -1 : 0) - (b.severity === 'critical' ? -1 : 0) || order[a.type] - order[b.type]);
  let text = `Mission Control${host ? ` on ${host}` : ''}\n\n${sorted.map((e) => formatEvent(e, now)).join('\n\n')}`;
  if (text.length > TELEGRAM_MAX) text = `${text.slice(0, TELEGRAM_MAX)}\n…\nRun: 0to1 ops check`;
  return text;
}

// ── channels ─────────────────────────────────────────────────────────────────────────────────────
/**
 * Telegram Bot API sendMessage. Never throws and never returns the token.
 * → { ok: true } | { ok: false, error }
 */
export async function sendTelegram({ token, chatId, text, fetch: fetchFn = globalThis.fetch, timeoutMs = 15000 }) {
  if (!token || !chatId) return { ok: false, error: 'not configured' };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: ctl.signal,
    });
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (res.ok && body?.ok !== false) return { ok: true };
    return { ok: false, error: `HTTP ${res.status}${body?.description ? `: ${String(body.description).split(token).join('[token]')}` : ''}` };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? 'timeout' : String(err?.message ?? err);
    return { ok: false, error: msg.split(token).join('[token]') };
  } finally {
    clearTimeout(timer);
  }
}

/** Telegram settings: the token from the service env or the secret store, the owner id from config. */
export function telegramConfig(ctx, env = process.env) {
  const token = env.TELEGRAM_BOT_TOKEN || ctx.secrets.get('TELEGRAM_BOT_TOKEN') || '';
  const chatId = String(ctx.get('telegram.ownerId') ?? '').trim();
  return { token, chatId, ready: !!(token && chatId) };
}

const topicFor = (id) => `ops ${id}`;

/** Handoff for one critical problem. → file name or null. Never throws. */
export function writeHandoff(e, { dir, now = new Date(), log = () => {} }) {
  const steps = [];
  if (e.fix) steps.push({ text: 'Run the fix command.', commands: [{ where: 'server', command: e.fix }] });
  steps.push({ text: 'Check that the problem is gone.', commands: [{ where: 'server', command: '0to1 ops check' }] });
  try {
    return handoffs.create({ dir, topic: topicFor(e.id), what: e.message, why: 'Mission Control found a critical problem and cannot fix it alone.', from: 'ops', steps, now }).file;
  } catch (err) {
    log(`handoff for ${e.id} was not written: ${err.message}`);
    return null;
  }
}

/**
 * Compare results with the stored state, send what is new, save the state.
 * deps: { now (ms), fetch, env, telegram: {token, chatId}, host, log(line), handoffDir, stateFile }
 * → { events, text, telegram: {ok, error} | null, handoffs: [file] }
 */
export async function processResults(ctx, results, deps = {}) {
  const now = deps.now ?? Date.now();
  const log = deps.log ?? (() => {});
  const file = deps.stateFile ?? stateFile(ctx);
  const dir = deps.handoffDir ?? ctx.paths.handoffs;
  const prev = loadState(file);
  const { events, state } = decide(results, prev, now, { realertMs: deps.realertMs });
  if (!events.length) {
    saveState(file, state);
    return { events, text: '', telegram: null, handoffs: [] };
  }

  // Critical problems always get a handoff file. A fixed problem closes its handoff.
  const written = [];
  for (const e of events) {
    if (e.type === 'problem' && e.severity === 'critical') {
      const f = writeHandoff(e, { dir, now: new Date(now), log });
      if (f) { e.handoff = f; written.push(f); if (state.checks[e.id]) state.checks[e.id].handoff = f; }
    } else if (e.type === 'recovered' && e.handoff) {
      try { handoffs.markDone({ dir, name: e.handoff }); } catch { /* already done by the human */ }
      e.handoff = null;
    }
  }

  const text = formatMessage(events, { host: deps.host, now });
  const tg = deps.telegram ?? telegramConfig(ctx, deps.env);
  let telegram = null;
  if (tg.token && tg.chatId) {
    telegram = await sendTelegram({ token: tg.token, chatId: tg.chatId, text, fetch: deps.fetch });
    if (!telegram.ok) log(`telegram alert failed: ${telegram.error}`);
  }
  // Delivered = Telegram took it, or Telegram is not set up (then the log and the handoff are the channels).
  const delivered = telegram ? telegram.ok : true;
  saveState(file, confirm(state, prev, events, delivered || written.length > 0 && events.every((e) => e.handoff)));
  for (const line of text.split('\n')) log(line);
  return { events, text, telegram, handoffs: written };
}
