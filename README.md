# 0to1 Mission Control

Mission Control is a self-hosted dashboard that runs Claude Code agents for you: chats, coding
tasks and crews of agents that plan, build, review and report in plain English. It runs on your
own laptop or server, with your own Claude account and your own keys. It is for founders and
small teams who want many agents at work without a hosted service in the middle.
By [0to1.space](https://0to1.space).

![The Tasks board: backlog, in progress and human review](docs/img/tasks.png)

## What you get

- **Chats.** One agent per chat, for questions, research and plans. Each chat is a live terminal.
- **Tasks.** Coding work in its own git worktree and branch, with a board, a terminal and a diff view.
- **Core roles.** Orchestrator, planner, coder and reviewer. The reviewer runs 7 sub-reviewers in parallel and gives one verdict.
- **Crews.** Designer and design reviewer. A video crew is optional.
- **Skill packs.** Community skills for planning, reviews, design and SEO, installed from their official sources when you pick them.
- **Import.** Your Claude Code skills, agents, plugins, MCP servers and memories work here. Continue past chats in the dashboard.
- **Remote access.** Open the dashboard from your laptop or phone over Tailscale or an SSH tunnel. The port is never public.
- **A model per chat.** Your Claude plan by default. Private or cheap models, or another provider, from one menu.
- **Handoffs.** When an agent needs you (a login, `sudo`, a payment), it writes a note with the exact steps.
- **Schedules.** Start an agent on a timer: a morning plan, a weekly update, your own prompt.
- **Telegram.** Run and watch agents from your phone: one topic per session, approve buttons.
- **Ops alerts.** One message when something breaks and one when it is fixed: disk, keys, backups.
- **Shared chat memory.** A fact you teach one chat is known to the next chat.
- **Nothing hosted.** There is no cloud of ours. Every part runs on your machine.

## Install in 5 minutes

You need macOS or Linux, Node.js 22.13 or newer, `git`, `tmux`, and
[Claude Code](https://claude.com/claude-code) with a Claude account. Setup checks these for
you and prints the install command for each missing one.

### Laptop or VPS?

Mission Control runs on one machine. Start on the laptop if you are not sure.

| | This laptop | A server (VPS) |
|---|---|---|
| Uptime | Agents work while the laptop is on and awake | 24/7 |
| Cost | Free | About $5 to $20 a month |
| Reach it from | This laptop only | Your laptop and phone, over a private network |
| Claude account | Your Claude Code login | A token from `claude setup-token` |

Already on the laptop? One command installs Mission Control on a server over SSH:

```bash
0to1 deploy <user@host>
```

It sends no key and no token. You type those on the server afterwards. The full comparison and
every step: [docs/DEPLOY.md](docs/DEPLOY.md).

### On your laptop

```bash
curl -fsSL https://0to1.space/install.sh | bash
```

The installer starts the guided setup. At the end, open the dashboard:

```bash
0to1 open
```

### On a server (VPS)

Use a normal user, not `root`.

```bash
curl -fsSL https://0to1.space/install.sh | bash
```

Setup asks for a Claude token. Make one on a machine that has a browser: `claude setup-token`.
The dashboard listens on `127.0.0.1` only. To open it from your laptop or phone, run
`0to1 connect tailscale` on the server. It sets up Tailscale Serve with your consent, or you
choose an SSH tunnel. **Never open the port to the internet.**
Steps: [docs/DEPLOY.md](docs/DEPLOY.md#open-the-dashboard-from-your-laptop-or-phone).

### From a git clone

```bash
git clone https://github.com/Ash-code183/0to1-mission-control
cd 0to1-mission-control
bash install.sh --from .
```

### Already use Claude Code?

- **Same machine:** your setup already works. Dashboard agents run with your own `~/.claude`:
  your skills, agents, rules, `CLAUDE.md`, plugins and MCP servers.
- **A VPS:** copy the setup from your laptop with `0to1 import --from laptop`. It never replaces
  a file that exists.
- **Past chats:** continue a past conversation in the dashboard with `0to1 import --chats`.

```bash
0to1 import --list     # what Mission Control sees; changes nothing
0to1 import            # guided: one question per part
```

Private mode, the role menu and memories: [docs/IMPORT.md](docs/IMPORT.md).

### The guided setup: 15 steps

`0to1 setup` shows one step at a time ("Step 4 of 15"). Nine steps are optional. On an optional
step, press **Enter** to set it up now, **s** to skip it, or **?** to read what it is.

| # | Step | Required | What happens |
|---|---|---|---|
| 1 | Machine | yes | Checks Node.js, git, tmux and Claude Code. Prints install hints |
| 2 | Basics | yes | This laptop or a server (VPS), your name, your timezone, the dashboard address |
| 3 | Claude account | yes | Laptop: your normal login. Server: a token from `claude setup-token` |
| 4 | Autonomy | yes | Let agents work without a click for each action (default: yes) |
| 5 | Features | yes | Pick the modules. The recommended ones are selected |
| 6 | Your Claude Code setup | optional | Bring in your skills, agents, plugins, MCP servers, memories and past chats |
| 7 | Web search and browsing | optional | Tavily key (free plan), Exa key, the Obscura fast browser |
| 8 | Skill packs | optional | Community skill packs from their official sources |
| 9 | Private and cheap models | optional | Venice daily keys, a paid Venice key, or your own endpoint |
| 10 | Telegram | optional | Control from your phone: bot token, your user ID, the group ID |
| 11 | Laptop | optional (server only) | Laptop bridge and the handoff folder on your desktop |
| 12 | Remote access (Tailscale) | optional (server only) | Guided Tailscale install and `tailscale serve`, or an SSH tunnel. Never public |
| 13 | More models | optional | OpenRouter key, Cursor key |
| 14 | Start on boot | optional | systemd or launchd |
| 15 | Finish | yes | Health check, the checklist, the dashboard address, a first chat and a first task |

You can stop at any time. Run `0to1 setup` again and it asks only for what is missing.

**Skipped a step? Finish it later with one command.**

```bash
0to1 setup --status        # the checklist: done, skipped, and the command for each open step
0to1 connect               # every integration with its status
0to1 connect telegram      # set up one integration now
```

Services for `0to1 connect`: `claude`, `import`, `packs`, `tavily`, `exa`, `obscura`, `venice`
(alias `cheaptokens`), `telegram`, `laptop`, `tailscale`, `openrouter`, `cursor`, `video`, `autostart`.

The full guide, one section per step, with where to get each key and what it costs:
[docs/ONBOARDING.md](docs/ONBOARDING.md).

## Let your AI agent set it up

A coding agent can do the install for you. Give it this prompt:

```
Set up 0to1 Mission Control on this machine using AGENTS.md
(https://github.com/Ash-code183/0to1-mission-control/blob/main/AGENTS.md).
```

The agent follows [AGENTS.md](AGENTS.md). It never asks you to paste a key into the chat. For
each key it gives you one command with a hidden prompt, and you type the key there yourself.

## Dashboard tour

| | |
|---|---|
| ![Home](docs/img/home.png) **Home.** What needs you, what is running, and the box that starts new work. | ![Model menu](docs/img/new-chat-model-picker.png) **A model per chat.** Your Claude plan, or a private model. |
| ![Task detail](docs/img/task-detail.png) **Task terminal.** Watch the agent work. Type to it at any time. | ![Diff](docs/img/task-diff.png) **Diff view.** Review the change, comment on lines, send the comments to the agent. |
| ![Monitor](docs/img/monitor.png) **Monitor.** Every running agent on one screen. | ![Handoffs](docs/img/settings-handoffs.png) **Handoffs.** The steps an agent needs from you, ready to copy. |

Every area in detail, and how to use it from a phone: [docs/DASHBOARD.md](docs/DASHBOARD.md).

## Modules

Mission Control is a set of modules. Step 5 of setup turns on the recommended ones. Change the
choice at any time with `0to1 setup --reconfigure`.

| Module | What it gives you | Default | Keys it needs |
|---|---|---|---|
| `core` | The dashboard: chats, tasks, the model menu, scheduled jobs | always on | Claude token (`claude setup-token`) on a server |
| `playbook` | Working rules for every agent: verify before "done", stay in scope, plain English | on | none |
| `roles` | The four core roles: orchestrator (splits a goal into tasks and watches the agents), planner (writes the goal brief), coder (builds from the brief and shows check output), reviewer (7 parallel sub-reviewers, one verdict). Also the base rules for every task agent | on | none |
| `import` | Brings in your Claude Code setup: skills, agents, plugins, MCP servers, memories, past chats | on | none |
| `tools` | Web search (Tavily, Exa), current library docs (Context7), browsers (Playwright; optional Obscura) | on | optional: `TAVILY_API_KEY`, `EXA_API_KEY` |
| `router` | Pick a model per chat or task: your Claude plan, or another provider | on | optional: one key per provider you add |
| `private` | Private chats on private models through your own key | on | a Venice key (daily or paid) or your own endpoint, to use it |
| `packs` | Community skill packs from their official sources. Nothing is installed until you pick it | on | none |
| `handoffs` | When an agent needs you, it writes a note with exact steps | on | none |
| `ops` | Health checks and alerts: disk, key expiry, low balance, backups | on | none |
| `memory` | All chats share one memory; a new chat sees what recent chats did | on | none |
| `telegram` | Run and watch agents from Telegram | off | `TELEGRAM_BOT_TOKEN` |
| `bridge` | Connects a server install to your laptop: handoff notes, a browser you can see. Also the guided Tailscale setup | off | none (SSH key) |
| `crews-design` | Designer and design-reviewer agents | on | none |
| `crews-ops` | Skills: plain-English reports, verification gate, second-model review, brand | on | optional: `CURSOR_API_KEY` |
| `crews-video` | Ten agents that make brand videos. Downloaded only when you ask | off | `VENICE_API_KEY`; optional: `PEXELS_API_KEY`, `PIXABAY_API_KEY`, `GETXAPI_KEY` |

Every setting and every key: [docs/CONFIG.md](docs/CONFIG.md).

## How work flows

```
you ──► chat or ticket ──► planner (goal brief) ──► coders (one worktree each)
                                                          │
you ◄── report: conclusion, then a table ◄── reviewer (7 sub-reviewers) ◄──┘
         (and a handoff note when an agent needs you)
```

## Security defaults

- **Local only.** The dashboard listens on `127.0.0.1`. It can start shells, and it has no
  login. Do not bind it to a public address.
- **Remote access through Tailscale Serve** or an SSH tunnel. Your devices reach it over your
  private network. Mission Control never uses Tailscale Funnel, and `0to1 doctor` fails when it is on.
- **Secrets stay in one place.** `~/.0to1/secrets/*.env`, mode 0600. Values are never printed.
  A key reaches only the processes that need it (three scopes: `core`, `models`, `tools`).
- **Keys are typed at a hidden prompt.** Not in a chat, not on a command line, not in a handoff note.
- **Private mode has an egress guard.** It blocks the Anthropic hosts and logs every host a
  private chat contacts.
- **Agents ask first.** Deploys, posts, sends and anything that costs money need your yes.

Read the one-page threat model before you put this on a server: [docs/SECURITY.md](docs/SECURITY.md).

## What v1 does not do

- No automatic replies on your personal messengers.
- No trade execution, and no trading skills.
- No hosted service. You run it. You own the data.

## Everyday commands

```bash
0to1 status      # what is running
0to1 open        # the dashboard address (on a laptop it also opens the browser)
0to1 doctor      # check every part; each problem comes with a fix
0to1 help        # all commands
```

## Docs

- [Onboarding](docs/ONBOARDING.md): the 15 setup steps, every key, first chat and first task
- [Laptop or VPS](docs/DEPLOY.md): `0to1 deploy`, the server, remote access with Tailscale
- [Bring in your Claude Code setup](docs/IMPORT.md): `0to1 import`
- [Skill packs](docs/SKILL-PACKS.md): the list, sources and licences, your own packs
- [Dashboard tour](docs/DASHBOARD.md): every area, with screenshots
- [AGENTS.md](AGENTS.md): instructions for an AI agent that installs Mission Control for you
- [Configuration](docs/CONFIG.md): every setting and every secret
- [Security](docs/SECURITY.md): threat model and limits
- [Architecture](docs/ARCHITECTURE.md): how the parts fit, with a diagram

## Licence

MIT. Copyright (c) 2026 0to1.space. See [LICENSE](LICENSE).

Built by [0to1.space](https://0to1.space). The dashboard engine is built from an open-source
MIT project. Credits and its licence text are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
