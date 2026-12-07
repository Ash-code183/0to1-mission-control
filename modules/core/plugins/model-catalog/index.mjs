// model-catalog — engine plugin. Manifest id: "chat-rename".
// The dashboard's built-in model picker and rename box call these two fixed URLs, so the plugin id
// must stay "chat-rename" even though this folder is named model-catalog:
//   GET   /api/p/chat-rename/models/:harness   → { harness, models: [{ id, label }] }
//   PATCH /api/p/chat-rename/chats/:id {label} → { id, label }
// Grant: http.route.
import { createClaudeCatalog, createCursorCatalog, CURSOR_FALLBACK } from './lib/models.mjs';
import { renameChat } from './lib/rename.mjs';

export const PLUGIN_ID = 'chat-rename';

/** Engine plugin entry. `deps` is a test seam. */
export async function apply(ctx, deps = {}) {
  const claudeModels = deps.claudeModels ?? createClaudeCatalog({ logger: ctx.logger });
  const cursorModels = deps.cursorModels ?? createCursorCatalog();

  ctx.http.route('PATCH', '/chats/:id', async (req, res) => {
    const id = String(req.params.id ?? '');
    try {
      const r = await renameChat(id, req.body?.label, { dbFile: deps.dbFile });
      if (r.status === 200) ctx.logger.info({ chat: id, label: r.body.label }, 'model-catalog: chat renamed');
      return res.status(r.status).json(r.body);
    } catch (err) {
      ctx.logger.error({ chat: id, err: String(err) }, 'model-catalog: rename failed');
      return res.status(500).json({ error: 'rename failed' });
    }
  });

  ctx.http.route('GET', '/models/:harness', async (req, res) => {
    const harness = String(req.params.harness ?? '');
    if (harness === 'claude-code') return res.status(200).json({ harness, models: await claudeModels() });
    if (harness === 'cursor') {
      try {
        return res.status(200).json({ harness, models: await cursorModels() });
      } catch (err) {
        ctx.logger.error({ err: String(err) }, 'model-catalog: cursor models failed');
        return res.status(200).json({ harness, models: CURSOR_FALLBACK });
      }
    }
    return res.status(200).json({ harness, models: [] });
  });

  ctx.logger.info('model-catalog: armed');
}
