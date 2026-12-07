// handoffs — engine plugin. Manifest id: "handoffs".
// Routes (need grant http.route):
//   GET  /api/p/handoffs/list?status=open|done|all → { handoffs: [...] }
//   GET  /api/p/handoffs/show/:file                → one handoff
//   POST /api/p/handoffs/done/:file                → moves it to done/
// Panel (needs records.define + records.write + ui.panel): Settings page card "Handoffs" that lists
// the open handoffs as Markdown, each command in its own code block.
// Action (needs ui.action): "Mark handoff done" button on the same card.
// The engine's panels are declarative (a record store bound to a renderer), so a per-row button is
// not possible. Without the optional grants the plugin still serves the JSON routes.
import fs from 'node:fs';
import { handoffsDir, list, markDone, read, toMarkdown } from '../lib/handoffs.mjs';

const STORE = 'open';
const REFRESH_MS = 30_000;
const STATUSES = new Set(['open', 'done', 'all']);

const brief = (h) => ({ file: h.file, status: h.status, date: h.date, topic: h.topic, what: h.what, why: h.why, from: h.from, steps: h.steps, mtime: h.mtime });

/** Engine plugin entry. `opts` is a test seam: { dir, refreshMs }. */
export async function apply(ctx, opts = {}) {
  const dir = opts.dir ?? handoffsDir();
  let panel = false;
  let lastMarkdown = null;

  /** Rewrite the single panel record when the open list changed. Never throws. */
  async function refresh() {
    if (!panel) return;
    try {
      const open = list({ dir, status: 'open' });
      const markdown = toMarkdown(open);
      if (markdown === lastMarkdown) return;
      await ctx.records.put(STORE, { id: STORE, count: open.length, markdown, updatedAt: new Date().toISOString() });
      lastMarkdown = markdown;
    } catch (err) {
      ctx.logger.warn({ err: String(err?.message ?? err) }, 'handoffs: panel refresh failed');
    }
  }

  // Optional: panel. Each capability is tried on its own so a missing grant only removes that part.
  try {
    ctx.records.define({ name: STORE, scope: 'durable', mode: 'upsert', key: 'id' });
    ctx.ui.panel({ slot: 'settings.card', record: STORE, as: 'markdown', value: 'markdown', title: 'Handoffs: waiting for you' });
    panel = true;
  } catch (err) {
    ctx.logger.warn({ err: String(err?.message ?? err).split('\n')[0] }, 'handoffs: panel is off (JSON routes still work)');
  }

  // Optional: "Mark handoff done" button with a one-field form.
  try {
    ctx.ui.action({
      id: 'done',
      label: 'Mark handoff done',
      slot: 'settings.card',
      schema: {
        type: 'object',
        properties: { file: { type: 'string', title: 'Handoff', description: 'File name or topic, for example 2026-01-31-vercel-login.txt or vercel-login.' } },
        required: ['file'],
        additionalProperties: false,
      },
      async run({ input }) {
        const r = markDone({ dir, name: String(input?.file ?? '') });
        await refresh();
        return { message: `Done: ${r.file}` };
      },
    });
  } catch (err) {
    ctx.logger.warn({ err: String(err?.message ?? err).split('\n')[0] }, 'handoffs: done button is off (use POST /done/:file or `0to1 handoff done`)');
  }

  ctx.http.route('GET', '/list', async (req, res) => {
    const status = STATUSES.has(String(req.query?.status)) ? String(req.query.status) : 'open';
    try {
      const items = list({ dir, status });
      refresh();
      return res.status(200).json({ status, handoffs: items.map(brief) });
    } catch (err) {
      ctx.logger.error({ err: String(err) }, 'handoffs: list failed');
      return res.status(500).json({ error: 'cannot read the handoff folder' });
    }
  });

  ctx.http.route('GET', '/show/:file', async (req, res) => {
    const h = read({ dir, name: String(req.params.file ?? '') });
    if (!h) return res.status(404).json({ error: 'no such handoff' });
    return res.status(200).json({ ...brief(h), text: h.text });
  });

  ctx.http.route('POST', '/done/:file', async (req, res) => {
    try {
      const r = markDone({ dir, name: String(req.params.file ?? '') });
      ctx.logger.info({ file: r.file }, 'handoffs: marked done');
      await refresh();
      return res.status(200).json({ file: r.file, status: 'done' });
    } catch (err) {
      if (err.code === 'HANDOFF_NOT_FOUND') return res.status(404).json({ error: 'no such open handoff' });
      ctx.logger.error({ err: String(err) }, 'handoffs: done failed');
      return res.status(500).json({ error: 'cannot move the handoff' });
    }
  });

  if (panel) {
    await refresh();
    // New files arrive from agents and the CLI: watch the folder, and poll as a safety net.
    let watcher = null;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      watcher = fs.watch(dir, { persistent: false }, () => { refresh(); });
      watcher.on('error', () => {});
    } catch { /* polling still runs */ }
    const timer = setInterval(refresh, opts.refreshMs ?? REFRESH_MS);
    timer.unref?.();
    ctx.effect(() => { clearInterval(timer); try { watcher?.close(); } catch { /* closed */ } });
  }
  ctx.logger.info({ panel }, 'handoffs: armed');
  return { refresh };
}
