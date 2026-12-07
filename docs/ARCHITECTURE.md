# Architecture

Mission Control has four layers. Each layer talks only to the one below it.

```mermaid
flowchart TD
  you([You: browser, terminal, Telegram])
  subgraph cli["0to1 CLI (cli/)"]
    cmds["built-in commands<br/>setup, start, doctor, secret, config, backup"]
    modcmds["module commands<br/>handoff, memory, private, keys, providers, playbook"]
    pass["unknown command → passed to the engine<br/>task, add-agent, learn, recall"]
  end
  subgraph engine["Engine (dashboard on 127.0.0.1:7777)"]
    ui["web dashboard: chats, tasks, schedules, diffs"]
    plugins["plugins from modules<br/>model catalog, jobs, handoffs, chat keeper"]
    tmux["one tmux session per agent"]
  end
  subgraph agents["Agents"]
    shim["model shim (<home>/bin/claude)<br/>picks the model, adds memory settings,<br/>adds the worker prompt for task agents"]
    claude["Claude Code"]
    rules["prompt layers: founder harness → rules → role → task"]
  end
  subgraph models["Models"]
    plan["your Claude plan"]
    prov["other providers (router)"]
    priv["private proxy + egress guard → private model"]
  end
  you --> cli
  you --> ui
  cli --> engine
  ui --> tmux
  plugins --> ui
  tmux --> shim --> claude
  rules -. read by .-> claude
  claude --> plan
  claude --> prov
  claude --> priv
  svc["module services<br/>Telegram client, ops checks"] --> engine
  you --> svc
```

The same picture in words:

1. **CLI (`0to1`).** It sets up the install, starts and stops the engine, and stores settings
   and secrets. A command it does not know goes to the engine. So `0to1 task create …` and
   `0to1 learn …` are engine commands.
2. **Engine.** A local web server with the dashboard. It keeps chats, tasks and schedules in
   its own data folder. It starts each agent in a tmux session. Modules add plugins to it.
3. **Agents.** Every agent is a Claude Code process. The engine starts it through the **model
   shim**, a small script that is first on the agent's PATH. The shim picks the model for this
   chat or task, adds the memory settings, and adds the worker prompt when the agent runs in a task.
4. **Models.** Your Claude plan is the default. The router can send a chat to another provider.
   Private mode sends a chat through a local proxy and an egress guard to a private model.

## What happens when you make a task

```
0to1 task create …  (or the dashboard)
   → engine: new git worktree + branch, new tmux session
   → shim: model for this task, memory settings, worker prompt
   → Claude Code: reads the founder harness and the rules, then the task prompt (goal brief)
   → worker: recall → build → run the project's checks → commit → learn → report
   → reviewer agent: 7 sub-reviewers → verdict
   → you: read the report, review the diff, merge
```

When the worker needs you, it writes a note in `<home>/handoffs/`. The handoffs module shows the
note in the dashboard. The bridge copies it to your laptop. The ops module can alert you on
Telegram.

## Two folders

**The app** (this repository; `$MC_APP`). Read-only at run time.

```
cli/bin/0to1.mjs     CLI entry
cli/lib/             shared code: paths, config, secrets, module loader, engine launcher
cli/commands/        built-in commands
modules/<id>/        one folder per module
engine/              how the engine is built: upstream version + our patches
docs/  scripts/
```

**The home folder** (`~/.0to1`; `$MC_HOME`). Everything that is yours.

```
config.json          settings
secrets/             core.env, models.env, tools.env (0600)
engine/              the engine's data: chats, tasks, logs, plugin list
bin/                 engine binary + model shims (first on every agent's PATH)
playbook/            your rendered founder harness and rules
handoffs/            notes for you (done/ holds finished notes)
memory/              shared chat memory
private/             private mode: its own Claude config folder, egress log
crews/video/         the video crew (only when turned on)
backups/  logs/  run/  state/
```

Mission Control writes outside the home folder in three cases, and only after you say yes:
links in `~/.claude` (agents, skills, rules), one marked block in `~/.claude/CLAUDE.md`, and
the boot service file.

## Modules

A module is a folder with a `module.json`. The manifest says what the module needs and what it
adds. The CLI reads every manifest. Nothing else is hard-wired.

| Manifest field | What the CLI does with it |
|---|---|
| `default`, `required`, `order` | Which modules setup turns on, and in which order |
| `requires.bins`, `requires.secrets`, `requires.modules` | `0to1 doctor` and `0to1 secret check` report what is missing |
| `config` | Setup asks for these settings |
| `commands` | New `0to1 <name>` commands |
| `plugins` | Engine plugins: HTTP routes, dashboard panels, jobs |
| `claude` | Agents, skills and rules to link into `~/.claude` |
| `roles` | Agents shown in the dashboard role menu |
| `services` | Long-running helper processes that `0to1 start` runs |
| `setup`, `doctor` | The module's own setup step and health checks |

| Module | Adds |
|---|---|
| `core` | The engine, the model menu, scheduled jobs, the chat keeper |
| `playbook` | The founder harness and the rules (layers 1 and 2 of every prompt) |
| `roles` | The worker prompt (layer 3 for task agents) |
| `router` | The model shim and other providers |
| `tools` | MCP servers: search, library docs, browser |
| `private` | The private proxy, the egress guard, the key pool |
| `handoffs` | Notes for you, in the dashboard and on the command line |
| `memory` | Shared memory and chat summaries |
| `ops` | Health checks and alerts |
| `telegram` | The Telegram client service |
| `bridge` | The link to your laptop |
| `crews-design`, `crews-ops`, `crews-video` | Agents and skills for design, daily work and video |

## The four prompt layers

```
founder harness  →  rules  →  role prompt  →  task prompt
(playbook)          (playbook)  (engine, roles, crews)  (goal brief)
```

A later layer is more specific and wins. Details: `modules/roles/README.md`.

## Design choices

- **Your machine, your account.** No server of ours is in any path.
- **The engine has its own home.** It lives inside `~/.0to1/engine`, with its own tmux socket
  folder. It does not touch another install on the same machine.
- **Secrets by scope.** A key reaches only the kind of process that needs it.
- **No runtime dependencies in the CLI.** It needs Node.js 22.13 or newer and nothing from npm.
- **Everything is a file.** Settings, notes, memory and rules are plain files. You can read
  them, back them up and put them in git.
