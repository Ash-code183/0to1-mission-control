// jobs plugin — pure helpers (no I/O, no DB): allow-list, exit mapping,
// redaction, cron "previous due" and the catch-up decision. Unit-tested in test/.
import path from 'node:path';
import crypto from 'node:crypto';

export const SCRIPT_RE = /^[A-Za-z0-9._/-]+$/;
export const ARG_RE = /^[A-Za-z0-9._=-]+$/;
export const MAX_ARGS = 8;
export const OUTCOMES = new Set(['done', 'blocked', 'failed']);

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
/** nanoid-shaped id (same alphabet, 12 chars) so run ids look like core's. */
export function randomId(n = 12) {
  const bytes = crypto.randomBytes(n);
  let out = '';
  for (let i = 0; i < n; i++) out += ID_ALPHABET[bytes[i] & 63];
  return out;
}

/** Secret-shaped text is masked before every DB write and log response. */
const REDACT = [
  /\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/g, // telegram bot token
  /\b(bearer|token|api[_-]?key|cookie|secret|password|authorization)\b([ =:]+)\S+/gi,
  /\b[A-Za-z0-9+/_-]{40,}={0,2}\b/g, // long opaque strings (keys, cookies, jwts)
  /\b[0-9a-fA-F]{32,}\b/g, // hex keys
];
export function redact(text) {
  let s = String(text ?? '');
  s = s.replace(REDACT[0], '[redacted]');
  s = s.replace(REDACT[1], (_m, k, sep) => `${k}${sep}[redacted]`);
  s = s.replace(REDACT[2], '[redacted]');
  s = s.replace(REDACT[3], '[redacted]');
  return s;
}

/** Splits the UI's space-separated `args` string into argv tokens (no shell, no quoting). */
export function splitArgs(args) {
  if (Array.isArray(args)) return args.map(String);
  if (typeof args !== 'string') return [];
  return args.split(/\s+/).filter(Boolean);
}

/**
 * Allow-list check. Returns `{ scriptPath, args, resultFile }` or throws with a
 * human message. The script must be a relative path that stays inside
 * `repoPath` (after symlink resolution, when `realpath` is given) and must be
 * executable (when `isExecutable` is given); args match ARG_RE, max MAX_ARGS.
 */
export function validateJob(repoPath, config, io = {}) {
  if (typeof repoPath !== 'string' || !path.isAbsolute(repoPath)) {
    throw new Error('repo_path must be an absolute path');
  }
  const cfg = config && typeof config === 'object' ? config : {};
  const script = cfg.script;
  if (typeof script !== 'string' || !script.trim()) throw new Error('config.script is required');
  if (!SCRIPT_RE.test(script)) throw new Error(`config.script has characters outside ${SCRIPT_RE}`);
  if (path.isAbsolute(script)) throw new Error('config.script must be relative to repo_path');
  if (script.split('/').includes('..')) throw new Error('config.script must not contain ".."');

  const repoReal = io.realpath ? io.realpath(repoPath) : path.resolve(repoPath);
  const joined = path.resolve(repoReal, script);
  const scriptReal = io.realpath ? io.realpath(joined) : joined;
  const rel = path.relative(repoReal, scriptReal);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('config.script resolves outside repo_path');
  }
  if (io.isExecutable && !io.isExecutable(scriptReal)) {
    throw new Error(`config.script is not an executable file: ${script}`);
  }

  const args = splitArgs(cfg.args);
  if (args.length > MAX_ARGS) throw new Error(`config.args has more than ${MAX_ARGS} tokens`);
  for (const a of args) {
    if (!ARG_RE.test(a)) throw new Error(`config.args token "${a}" has characters outside ${ARG_RE}`);
  }

  let resultFile = null;
  if (cfg.resultFile !== undefined && cfg.resultFile !== null && cfg.resultFile !== '') {
    if (typeof cfg.resultFile !== 'string' || !SCRIPT_RE.test(cfg.resultFile) || path.isAbsolute(cfg.resultFile) || cfg.resultFile.split('/').includes('..')) {
      throw new Error('config.resultFile must be a relative path inside repo_path');
    }
    resultFile = path.resolve(repoReal, cfg.resultFile);
    if (path.relative(repoReal, resultFile).startsWith('..')) {
      throw new Error('config.resultFile resolves outside repo_path');
    }
  }
  return { scriptPath: scriptReal, args, resultFile, repoReal };
}

/** Redacts every string value in a JSON-ish value (strings inside objects/arrays, keys untouched). */
export function redactDeep(v, depth = 0) {
  if (typeof v === 'string') return redact(v);
  if (depth > 6 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, depth + 1));
  const out = {};
  for (const [k, val] of Object.entries(v)) out[k] = redactDeep(val, depth + 1);
  return out;
}

/** Result file contents are trusted only as far as the envelope: outcome enum + non-empty summary. Strings are redacted. */
export function parseResultFile(text) {
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    if (!OUTCOMES.has(v.outcome) || typeof v.summary !== 'string' || !v.summary.trim()) return null;
    const out = { outcome: v.outcome, summary: redact(v.summary).slice(0, 2000) };
    for (const [k, val] of Object.entries(v)) {
      // links come from the plugin; logPath is a path (the long-string redaction would mangle it) and the log link covers it
      if (k === 'outcome' || k === 'summary' || k === 'links' || k === 'logPath') continue;
      if (['string', 'number', 'boolean'].includes(typeof val) || (val && typeof val === 'object')) out[k] = redactDeep(val);
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Maps a finished child to the `runs` row terminal state.
 * `exit` = { code, signal, timedOut }, `fileResult` = parseResultFile() or null,
 * `tail` = last log lines (already redacted), `logUrl` = link for the card.
 */
export function mapExit(exit, fileResult, tail, logUrl) {
  const links = logUrl ? [{ label: 'log', url: logUrl }] : [];
  const errorText = tail && tail.length ? tail.join('\n') : undefined;
  const base = fileResult ? { ...fileResult } : null;

  if (exit.timedOut || exit.code === 124 || exit.code === 137) {
    const summary = `timed out${exit.timeoutMs ? ` after ${Math.round(exit.timeoutMs / 60000)} min` : ''}` + (exit.code != null ? ` (exit ${exit.code})` : exit.signal ? ` (${exit.signal})` : '');
    return { status: 'failed', result: { ...(base ?? {}), outcome: 'failed', summary: base?.summary ? `${summary}. ${base.summary}` : summary, links }, error: errorText };
  }
  if (base) {
    const status = base.outcome;
    return { status, result: { ...base, links }, error: status === 'done' ? undefined : errorText };
  }
  if (exit.code === 0) return { status: 'done', result: { outcome: 'done', summary: 'exit 0', links } };
  const summary = exit.code != null ? `exit ${exit.code}` : `killed by ${exit.signal ?? 'signal'}`;
  return { status: 'failed', result: { outcome: 'failed', summary, links }, error: errorText };
}

// ── cron: previous due time (vendored; croner is not resolvable from the plugin dir) ──

function parseField(field, min, max, names) {
  const set = new Set();
  for (const part of field.split(',')) {
    let [range, stepStr] = part.split('/');
    const step = stepStr ? Number(stepStr) : 1;
    if (!Number.isInteger(step) || step < 1) throw new Error(`bad cron step: ${part}`);
    let lo;
    let hi;
    if (range === '*' || range === '?') {
      lo = min;
      hi = max;
    } else {
      const [a, b] = range.split('-').map((s) => {
        const n = names && names[s.toLowerCase()] !== undefined ? names[s.toLowerCase()] : Number(s);
        if (!Number.isInteger(n)) throw new Error(`bad cron value: ${s}`);
        return n;
      });
      lo = a;
      hi = b === undefined ? (stepStr ? max : a) : b;
    }
    if (lo < min || hi > max || lo > hi) throw new Error(`cron value out of range: ${part}`);
    for (let v = lo; v <= hi; v += step) set.add(v);
  }
  return set;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const DOWS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/** 5-field cron → matcher over wall-clock fields. Supports * , - / and names. */
export function parseCron(expr) {
  const f = String(expr).trim().split(/\s+/);
  if (f.length !== 5) throw new Error(`cron must have 5 fields: "${expr}"`);
  const minute = parseField(f[0], 0, 59);
  const hour = parseField(f[1], 0, 23);
  const dom = parseField(f[2], 1, 31);
  const month = parseField(f[3], 1, 12, MONTHS);
  const dowRaw = parseField(f[4], 0, 7, DOWS);
  const dow = new Set([...dowRaw].map((d) => (d === 7 ? 0 : d)));
  const domStar = f[2] === '*' || f[2] === '?';
  const dowStar = f[4] === '*' || f[4] === '?';
  return {
    matches(w) {
      if (!minute.has(w.minute) || !hour.has(w.hour) || !month.has(w.month)) return false;
      const domOk = dom.has(w.day);
      const dowOk = dow.has(w.dow);
      if (domStar && dowStar) return true;
      if (domStar) return dowOk;
      if (dowStar) return domOk;
      return domOk || dowOk; // vixie-cron semantics when both are restricted
    },
  };
}

const fmtCache = new Map();
function wallClock(date, tz) {
  let fmt = fmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      weekday: 'short',
    });
    fmtCache.set(tz, fmt);
  }
  const p = {};
  for (const part of fmt.formatToParts(date)) p[part.type] = part.value;
  return {
    minute: Number(p.minute),
    hour: Number(p.hour) % 24,
    day: Number(p.day),
    month: Number(p.month),
    dow: DOWS[p.weekday.toLowerCase().slice(0, 3)],
  };
}

/**
 * Most recent minute ≤ `now` at which `cron` was due in `tz`, searching back at
 * most `windowMs` (default 24 h). Returns a Date (start of that minute) or null.
 */
export function previousDue(cron, tz, now = new Date(), windowMs = 24 * 3600 * 1000) {
  const matcher = parseCron(cron);
  const zone = tz || 'UTC';
  const t = new Date(now);
  t.setUTCSeconds(0, 0);
  const steps = Math.floor(windowMs / 60000);
  for (let i = 0; i <= steps; i++) {
    const cand = new Date(t.getTime() - i * 60000);
    if (matcher.matches(wallClock(cand, zone))) return cand;
  }
  return null;
}

/** 'YYYY-MM-DD HH:MM:SS' (SQLite datetime('now'), UTC) → Date; null-safe. */
export function parseSqliteUtc(s) {
  if (!s || typeof s !== 'string') return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
}

/**
 * Boot-time catch-up (run a missed job once after a restart): fire when the last
 * due time falls inside the window AND is later than both `last_run_at` and
 * the row's `created_at` (a schedule created after a due minute passed was never
 * "missed"). Returns `{ fire, dueAt }`.
 */
export function shouldCatchUp(row, now = new Date(), windowMs = 24 * 3600 * 1000) {
  const cfg = row.config ?? {};
  if (cfg.catchUp === false) return { fire: false, dueAt: null, reason: 'catchUp disabled' };
  if (!row.enabled) return { fire: false, dueAt: null, reason: 'schedule disabled' };
  let dueAt;
  try {
    dueAt = previousDue(row.cron, row.timezone, now, windowMs);
  } catch (err) {
    return { fire: false, dueAt: null, reason: `bad cron: ${err.message}` };
  }
  if (!dueAt) return { fire: false, dueAt: null, reason: 'no due minute in window' };
  const last = parseSqliteUtc(row.last_run_at);
  const created = parseSqliteUtc(row.created_at);
  if (last && last.getTime() >= dueAt.getTime()) return { fire: false, dueAt, reason: 'already ran' };
  if (created && created.getTime() >= dueAt.getTime()) return { fire: false, dueAt, reason: 'created after due' };
  return { fire: true, dueAt, reason: 'missed' };
}
