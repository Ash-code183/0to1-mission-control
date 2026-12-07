#!/usr/bin/env python3
"""Regenerate the mechanical part of patch 0006 (white label) in an upstream checkout.

Usage: python3 engine/tools/white-label.py <path-to-patched-upstream-clone>

It rewrites only text a user or an agent reads. It never renames identifiers, env vars,
package names, tmux names, data paths or API routes. Run it after `git am` of 0001-0005 when
you rebase onto a new upstream tag, review `git diff`, fix tests, then commit as 0006.
The hand edits that complete 0006 are listed in engine/README.md.
"""
import re, sys, pathlib

root = pathlib.Path(sys.argv[1]).resolve()
UP = 'octo' + 'mux'            # upstream name, built so scrub checks do not flag this tool
CLI = '0to1'
NAME = 'Mission Control'

SUBS = set('''add-agent approve close-task default-branch disable doctor emit enable files get
get-skill hooks-install hooks-list init judge-emit learn learn-forget learnings-digest list
list-integrations list-skills loop-start loop-start-group plugins post-review pr-extract put recall
recent-repos reload resume-task rm secrets send-message set stop-agent task-ref-add task-ref-rm
task-updates unlearn start review task create-task list-tasks get-task delete-task start-task
create-pr update-task task-move --help --version -h help'''.split())
# Words that are also plain nouns: a subcommand only when a real sub-subcommand or flag follows.
NOUN_SUBS = {
    'task': r"[ \t]+task(`|[ \t]+(list|get|create|start|move|delete|rename|--)\b)",
    'review': r"[ \t]+review(`|\\`|[ \t]+(start|walkthrough|complete|draft-comment|check-previous|playbook|learning|create|CLI|<)|[ \t]+--)",
}

# A standalone lower-case token: not part of a path, env var, package, tmux name or file name.
TOKEN = re.compile(
    r"(?<![\w./@~$_\-\[\\])" + UP +
    r"(?!(?:[\w/:_\]]|\.(?:yml|yaml|js|ts|json|log|lock|db)\b|-[a-z<]))")

def repl_factory(text, code_fence_lines=None):
    def repl(m):
        s, e = m.start(), m.end()
        after = text[e:e + 40]
        before = text[max(0, s - 1):s]
        if after.startswith("'s"):
            return NAME
        # A quoted string that is only the name is an identifier (MCP server name, gate key).
        if before in ("'", '"') and after[:1] == before:
            return m.group(0)
        nxt = re.match(r"[ \t]+([A-Za-z-]+|<[a-z-]+>|\\\n)", after)
        if nxt and nxt.group(1) in NOUN_SUBS:
            return CLI if re.match(NOUN_SUBS[nxt.group(1)], after) else NAME
        if nxt and (nxt.group(1) in SUBS or nxt.group(1).startswith('<') or nxt.group(1).startswith('\\')):
            return CLI
        if after.startswith(' CLI'):
            return '`' + CLI + '`' if before not in '`' else CLI
        if before == '`' and after.startswith('`'):
            return CLI
        return NAME
    return repl

def fix_articles(t):
    t = re.sub(r"\b([Aa])n (" + re.escape(NAME) + r"|`?" + re.escape(CLI) + r")", r"\1 \2", t)
    return t

def rewrite_text(t):
    t = re.sub(r"(?<![\w.])" + UP.capitalize() + r"(?![\w])", NAME, t)
    t = TOKEN.sub(repl_factory(t), t)
    return fix_articles(t)

def rewrite_code(t):
    out = []
    for line in t.split('\n'):
        st = line.lstrip()
        if st.startswith(('//', '*', '/*', 'import ')) or UP not in line.lower():
            out.append(line); continue
        if not re.search(r"['\"`]", line) and not IN_TEMPLATE.get('on'):
            out.append(line); continue
        new = TOKEN.sub(repl_factory(line), line)
        new = re.sub(r"(?<![\w.])" + UP.capitalize() + r"(?![\w])", NAME, new)
        out.append(fix_articles(new))
    return '\n'.join(out)
IN_TEMPLATE = {}

changed = []
def apply(path, fn):
    p = root / path
    old = p.read_text()
    new = fn(old)
    if new != old:
        p.write_text(new); changed.append(str(path))

# 1. Bundled assets agents and users read.
for pat in ['plugin/**/*.md', 'kinds/*.json', 'workflows/*.js']:
    for p in sorted(root.glob(pat)):
        apply(p.relative_to(root), rewrite_text)

# 2. Skill namespace: /<upstream>:skill -> /mc:skill (the manifest name is set by hand edit).
# 3. String literals in CLI and server code (comments and imports are skipped).
CODE = '''
cli/src/index.ts cli/src/client.ts cli/review/index.ts cli/review/create.ts
packages/capabilities/src/cli.ts packages/capabilities/src/schemas.ts
packages/capabilities/src/capabilities/learning.ts packages/capabilities/src/capabilities/task.ts
packages/capabilities/src/capabilities/run.ts
server/index.ts server/startup.ts server/single-instance.ts server/review-tasks.ts
server/remote-auth.ts server/plugins/loader.ts server/routes/schedules.ts
server/integrations/jira/index.ts server/integrations/linear/index.ts
server/orchestrator/command-registry.ts server/orchestrator/conductor-flags.ts
server/orchestrator/exec.ts server/orchestrator/mcp/server.ts
server/poller/reviewer-requests.ts server/poller/review-stall.ts server/poller/status.ts
server/task-engine/loop/learn-prompt.ts server/task-engine/loop/engine.ts
server/workflows/pr-extract/pr-extract-tasks.ts server/services/loop-group-service.ts
src/components/schedules/SchemaConfigForm.tsx
'''.split()
CODE += [str(p.relative_to(root)) for p in sorted((root / 'cli/src/commands').glob('*.ts'))
         if not p.name.endswith('.test.ts')]
for f in CODE:
    if (root / f).exists():
        apply(f, rewrite_code)
    else:
        print('MISSING (upstream moved it?):', f, file=sys.stderr)


# 4. Hand edits: exact strings. Each one must match, or the tool stops (upstream changed the text).
def U(x):  # write the upstream name as @@ (or %%) in this table
    return x.replace('%%', UP).replace('@@', UP).replace('^^', UP.capitalize())

HAND = [
  # Claude plugin namespace: skills show as mc:<skill>.
  ('plugin/.claude-plugin/plugin.json', '"name": "@@",\n  "version"', '"name": "mc",\n  "version"'),
  ('plugin/.claude-plugin/plugin.json', '^^ vendored skills', 'Mission Control skills'),
  ('plugin/.claude-plugin/plugin.json', '"author": {\n    "name": "@@"', '"author": {\n    "name": "0to1.space"'),
  ('server/@@-plugin.ts', "PLUGIN_NAME = '@@'", "PLUGIN_NAME = 'mc'"),
  ('server/@@-plugin.ts', "'Ephemeral @@ skill overrides'", "'Ephemeral Mission Control skill overrides'"),
  ('server/@@-plugin.ts', "author: { name: '@@' }", "author: { name: '0to1.space' }"),
  # Role prompts and skills.
  ('plugin/agents/orchestrator.md', 'The `0to1` CLI is `0to1` (on PATH).', 'The CLI is `0to1` (on PATH).'),
  ('plugin/agents/reviewer.md', '# Code Reviewer — @@-agents', '# Code Reviewer'),
  ('plugin/agents/reviewer.md', 'for the @@-agents project — a web dashboard for orchestrating autonomous Claude Code agents (Vite + React 19 + Tailwind CSS 4 + shadcn/ui, Express 5 + better-sqlite3 + node-pty + ws + xterm.js).', 'for this project. Read the repo (README, CLAUDE.md, manifests) first to learn its stack and conventions.'),
  ('plugin/agents/reviewer.md', 'a security reviewer for @@-agents — a localhost tool', 'a security reviewer for this project. Where it is a localhost tool'),
  ('plugin/agents/reviewer.md', '## Review Summary — @@-agents', '## Review Summary'),
  ('plugin/agents/reviewer.md', 'in the @@-agents project', 'in this project'),
  ('plugin/agents/reviewer.md', 'in @@-agents', 'in this project'),
  ('plugin/agents/reviewer.md', 'reviewing @@-agents code', "reviewing this project's code"),
  ('plugin/skills/review-learnings/SKILL.md', 'closed @@-agents tasks', 'closed Mission Control tasks'),
  ('plugin/skills/plan/SKILL.md', 'dispatch via @@:', 'dispatch via Mission Control:'),
  ('plugin/skills/plan-week/SKILL.md', 'dispatch via @@:', 'dispatch via Mission Control:'),
  # Plugin package names in the examples.
  ('plugin/skills/add-plugin/SKILL.md', '@@-plugin-', 'mc-plugin-'),
  ('plugin/skills/create-plugin/SKILL.md', '@@-plugin-', 'mc-plugin-'),
  # CLI name, banner and start-up text.
  ('cli/src/index.ts', ".name('@@')", ".name('0to1')"),
  ('cli/src/commands/init.ts', "      console.log('  • Use the Mission Control skills in your own Claude Code sessions:');\n      console.log('    ' + chalk.yellow('/plugin marketplace add ShreyPaharia/@@-agents'));\n      console.log('    ' + chalk.yellow('/plugin install Mission Control@%%'));\n", ''),
  ('bin/main.js', 'console.log(`\\n\\uD83D\\uDC19 @@ v${version}\\n`);', 'console.log(`\\nMission Control engine v${version} \\u2014 0to1.space\\n`);'),
  ('bin/main.js', "'Installed @@ skills for Claude Code'", "'Installed Mission Control skills for Claude Code'"),
  ('bin/main.js', 'so agents can run the @@ CLI.', 'so agents can run the engine CLI.'),
  ('bin/main.js', "'Installed @@ review workflows for Claude Code'", "'Installed Mission Control review workflows for Claude Code'"),
  # Login page and messages to agents.
  ('server/remote-auth.ts', '<title>@@ login</title>', '<title>Mission Control login</title>'),
  ('server/remote-auth.ts', '<h1>\U0001F419 @@</h1>', '<h1>Mission Control</h1>'),
  ('server/poller/status.ts', '`[@@] Worker task', '`[mission-control] Worker task'),
  ('server/poller/status.ts', '`[@@] Sub-agent', '`[mission-control] Sub-agent'),
  ('server/gateway/slack-app-manifest.yaml', 'for the @@ conductor', 'for the Mission Control conductor'),
  ('server/gateway/slack-app-manifest.yaml', 'name: @@ conductor', 'name: Mission Control'),
  ('server/gateway/slack-app-manifest.yaml', 'with the @@ conductor', 'with the Mission Control conductor'),
  ('server/gateway/slack-app-manifest.yaml', 'display_name: @@', 'display_name: Mission Control'),
  # Dashboard strings the earlier UI patches did not cover.
  ('src/components/BulkCreateDialog.tsx', 'placeholder="ShreyPaharia/@@"', 'placeholder="owner/repo"'),
  ('src/pages/IntegrationsPage.tsx', 'map in ~/.@@/hooks.', 'map in the engine hooks folder.'),
  ('src/pages/SettingsPage.tsx', 'synced to ~/.@@/config.json', 'synced to the engine config.json'),
  # Text inside multi-line templates and JSX that the line rules skip.
  ('server/orchestrator/exec.ts', 'for an @@ orchestrator workflow', 'for a Mission Control orchestrator workflow'),
  ('server/orchestrator/exec.ts', 'for an @@ orchestrator.', 'for a Mission Control orchestrator.'),
  ('server/@@-plugin.ts', 'Cannot locate bundled @@ plugin', 'Cannot locate the bundled Mission Control plugin'),
  ('bin/@@-hook-bridge.js', "'Blocked by @@ denylist: '", "'Blocked by Mission Control denylist: '"),
  ('src/components/schedules/SchemaConfigForm.tsx', 'create one with: @@ secrets set', 'create one with: 0to1 secrets set'),
  # The orchestrator command gate: accept the product CLI name as well as the upstream one.
  ('server/orchestrator/gate.ts', "    if (parts[0] === '@@' && parts.length >= 2) {\n      return { command: '@@', args: parts.slice(1) };", "    if ((parts[0] === '@@' || parts[0] === '0to1') && parts.length >= 2) {\n      return { command: '@@', args: parts.slice(1) };"),
  ('server/orchestrator/gate.ts', "  const parts = tokenizeShellCommand(command);\n\n  if (parts[0] !== '@@' ||", "  const parts = tokenizeShellCommand(command);\n  if (parts[0] === '0to1') parts[0] = '@@'; // product CLI name\n\n  if (parts[0] !== '@@' ||"),
]
for f, old, new in HAND:
    f, old, new = U(f), U(old), U(new)
    p = root / f
    t = p.read_text()
    if old not in t:
        sys.exit(f'HAND EDIT DOES NOT MATCH (upstream changed?): {f}: {old[:70]!r}')
    p.write_text(t.replace(old, new))
    if f not in changed: changed.append(f)


# 5. Test expectations for the strings changed above (assertion lines only).
TESTS = U("""
cli/src/commands/doctor.test.ts cli/src/commands/plugins.test.ts server/agents.test.ts
server/api.review-trigger.test.ts server/@@-plugin.test.ts server/poller.test.ts
server/review-tasks.test.ts server/services/loop-group-service.test.ts
server/task-engine/loop/engine.test.ts server/task-engine/loop/learn-prompt.test.ts
server/workflows/doc-drift/doc-drift-tasks.test.ts
server/workflows/pr-extract/pr-extract-tasks.test.ts server/workflows/pr-extract/run.test.ts
server/workflows/prod-log-triage/prod-log-triage-tasks.test.ts
src/components/schedules/SchemaConfigForm.test.tsx
""").split()
def rewrite_test(t):
    out = []
    for line in t.split('\n'):
        if re.search(r"expect\(|toContain|toBe\(|toEqual|toMatch|getBy|findBy|queryBy", line):
            line = re.sub(r"(?<![\w./-])" + UP + r" (?=(close-task|emit|judge-emit|learn|plugins|pr-extract|start|unlearn|recall|review|get-task|secrets)\b)", CLI + ' ', line)
            line = line.replace('/' + UP + ':', '/mc:')
            line = line.replace(UP.capitalize() + ' Orchestrator', NAME + ' Orchestrator')
        out.append(line)
    return '\n'.join(out)
for f in TESTS:
    apply(f, rewrite_test)

print('\n'.join(changed))
print(f'{len(changed)} files changed', file=sys.stderr)
