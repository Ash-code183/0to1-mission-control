# 0to1 Mission Control

Run a company of Claude Code agents on your own laptop or server. Mission Control gives you one
dashboard for chats, coding tasks and scheduled jobs. Agents plan, build, review and report in
plain English. You use your own Claude account and your own keys. Nothing runs in our cloud,
because there is no cloud: every part runs on your machine. By [0to1.space](https://0to1.space).

<!-- screenshot placeholder: docs/img/dashboard.png (the dashboard with two tasks and one chat) -->
> _Screenshot: coming with the first release._

## Quick start (about 60 seconds)

You need: macOS or Linux, Node.js 22.13 or newer, `git`, `tmux`, and
[Claude Code](https://claude.com/claude-code) with a Claude account.

**On your laptop**

```bash
curl -fsSL https://0to1.space/install.sh | bash
0to1 open
```

The installer asks a few questions, then starts the dashboard at `http://127.0.0.1:7777`.

**On a server (VPS)**

```bash
curl -fsSL https://0to1.space/install.sh | bash
0to1 service install      # start at boot
```

Setup asks for a Claude token. Make one on any machine with `claude setup-token`.
To open the dashboard from your laptop or phone, use Tailscale Serve. Never open the port to
the internet. Steps: [docs/ONBOARDING.md](docs/ONBOARDING.md).

**From a git clone**

```bash
git clone https://github.com/Ash-code183/0to1-mission-control
cd 0to1-mission-control
bash install.sh --from .
```

Then:

```bash
0to1 doctor      # check every part; each problem comes with a fix
0to1 status      # what is running
0to1 help        # all commands
```

## Modules

Mission Control is a set of modules. Setup turns on the default ones. You can change this at
any time with `0to1 setup`.

| Module | What it gives you | Default | Keys it needs |
|---|---|---|---|
| `core` | The dashboard: chats, tasks, the model menu, scheduled jobs | always on | Claude token (`claude setup-token`) on a server |
| `playbook` | Working rules for every agent: verify before "done", stay in scope, plain English | on | none |
| `roles` | The base prompt for task workers: definition of done, report format | on | none |
| `tools` | Web search (Tavily, Exa), current library docs (Context7), a browser (Playwright) | on | optional: `TAVILY_API_KEY`, `EXA_API_KEY` |
| `router` | Pick a model per chat or task: your Claude plan, or another provider | on | optional: one key per provider you add |
| `private` | Private chats on private models through your own key | on | `VENICE_API_KEY` (or your own endpoint) to use it |
| `handoffs` | When an agent needs you (login, sudo, payment), it writes a note with exact steps | on | none |
| `ops` | Health checks and alerts: disk, key expiry, low balance | on | none |
| `memory` | All chats share one memory; a new chat sees what recent chats did | on | none |
| `telegram` | Run and watch agents from Telegram: one topic per session, approve buttons | off | `TELEGRAM_BOT_TOKEN` |
| `bridge` | Connects a server install to your laptop: handoff notes, a browser you can see | off | none (SSH key) |
| `crews-design` | Designer and design-reviewer agents: design every state, audit the build | on | none |
| `crews-ops` | Skills: plain-English reports, verification gate, second-model review, council, brand, GitHub | on | optional: `CURSOR_API_KEY` |
| `crews-video` | Ten agents that make brand videos. Downloaded only when you ask | off | `VENICE_API_KEY`; optional: `PEXELS_API_KEY`, `PIXABAY_API_KEY`, `GETXAPI_KEY` |

Every setting and every key: [docs/CONFIG.md](docs/CONFIG.md).

## How work flows

```
you ──► chat or ticket ──► planner (goal brief) ──► task workers (one worktree each)
                                                          │
you ◄── report: conclusion, then a table ◄── reviewer (7 sub-reviewers) ◄──┘
         (and a handoff note when an agent needs you)
```

## Security defaults

- **Local only.** The dashboard listens on `127.0.0.1`. It can start shells, and it has no
  login. Do not bind it to a public address.
- **Remote access through Tailscale Serve.** Your devices reach it over your private network.
- **Secrets stay in one place.** `~/.0to1/secrets/*.env`, mode 0600. Values are never printed.
  A key reaches only the processes that need it (three scopes: `core`, `models`, `tools`).
- **Private mode has an egress guard.** It blocks the Anthropic hosts and logs every host a
  private chat contacts.
- **Agents ask first.** Deploys, posts, sends and anything that costs money need your yes.

Read the one-page threat model before you put this on a server: [docs/SECURITY.md](docs/SECURITY.md).

## What v1 does not do

- No automatic replies on your personal messengers.
- No trade execution, and no trading skills.
- No hosted service. You run it. You own the data.

## Docs

- [Onboarding](docs/ONBOARDING.md): laptop, server, laptop bridge, Telegram, private mode, first task
- [Configuration](docs/CONFIG.md): every setting and every secret
- [Security](docs/SECURITY.md): threat model and limits
- [Architecture](docs/ARCHITECTURE.md): how the parts fit, with a diagram

## Licence

MIT. Copyright (c) 2026 0to1.space. See [LICENSE](LICENSE).
The dashboard engine is built from an open-source MIT project. Credits and its licence text are
in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
