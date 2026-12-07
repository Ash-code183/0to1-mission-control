// `0to1 import …` — bring in an existing Claude Code setup. Details: docs/IMPORT.md
import { parseFlags } from '../../cli/commands/lib/args.mjs';
import { runImport, listFlow, laptopFlow, privateFlow, rolesFlow, memoryFlow, chatsFlow, undoFlow } from './lib/run.mjs';

const USAGE = `0to1 import                                     guided: look at your setup, then choose what to add
0to1 import --list [--json] [--limit N]         what is in ~/.claude, the Claude Desktop app and past conversations
0to1 import --from laptop [--chats] [--dry-run] [--yes]   copy the setup from your laptop (needs: 0to1 connect laptop)
0to1 import --private [--skills a,b] [--mcp a,b]          your skills and MCP servers for private sessions
0to1 import --roles [--agents a,b]              your agents in the dashboard role menu
0to1 import --memory [--dry-run]                fold project memories into shared memory
0to1 import --chats [--session <id>[,<id>]] [--cwd <folder>] [--model <name>] [--limit N] [--json]   continue past conversations in the dashboard
0to1 import --undo [--yes]                      remove what "--from laptop" copied`;

export default {
  name: 'import',
  summary: 'Bring in your Claude Code setup: skills, agents, plugins, MCP servers, memories, past chats',
  usage: USAGE,
  help: 'Keys are never arguments. A key is asked with hidden input, or read from the environment variable of the same name.',
  /** deps: { run (ssh/rsync runner), fetchImpl } for tests. */
  async run(argv, ctx, deps = {}) {
    let flags;
    let rest;
    try {
      ({ flags, rest } = parseFlags(argv, {
        bool: ['list', 'json', 'private', 'roles', 'memory', 'chats', 'undo', 'yes', 'dry-run', 'help'],
        str: ['from', 'skills', 'mcp', 'agents', 'session', 'cwd', 'limit', 'model'],
        alias: { h: 'help', y: 'yes' },
      }));
    } catch (err) {
      ctx.log.err(err.message);
      console.log(USAGE);
      return 2;
    }
    if (flags.help || rest[0] === 'help') { console.log(USAGE); return 0; }
    if (rest.length) { ctx.log.err(`Unknown argument "${rest[0]}".`); console.log(USAGE); return 2; }
    const limit = flags.limit !== undefined ? Math.max(1, Math.min(500, Number(flags.limit) || 20)) : 20;

    if (flags.list) return listFlow(ctx, { json: !!flags.json, limit });
    if (flags.undo) return undoFlow(ctx, { yes: !!flags.yes });
    if (flags.from !== undefined) {
      if (flags.from !== 'laptop') { ctx.log.err('The only source is "laptop": 0to1 import --from laptop'); return 2; }
      return (await laptopFlow(ctx, { yes: !!flags.yes, chats: !!flags.chats, dryRun: !!flags['dry-run'], deps })).code;
    }
    if (flags.private) return privateFlow(ctx, { skills: flags.skills, mcp: flags.mcp });
    if (flags.roles) return rolesFlow(ctx, { agents: flags.agents });
    if (flags.memory) return memoryFlow(ctx, { dryRun: !!flags['dry-run'] });
    if (flags.chats) return chatsFlow(ctx, { session: flags.session, cwd: flags.cwd, model: flags.model, limit, json: !!flags.json, deps });

    if (!ctx.isInteractive() && !process.env.MC_IMPORT) return listFlow(ctx, { json: !!flags.json, limit });
    const res = await runImport(ctx, { inSetup: false, inStep: false, deps: { import: deps } });
    (res.status === 'done' ? ctx.log.ok : ctx.log.warn)(`Your Claude Code setup: ${res.detail || res.status}.`);
    return res.status === 'done' ? 0 : 1;
  },
};
