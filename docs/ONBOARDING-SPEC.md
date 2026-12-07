# Onboarding spec (contract for the setup CLI, the docs and the agent instructions)

Goal: a first-time user, or an AI agent working for them, gets from nothing to a working
dashboard in one guided pass. Every optional step can be skipped and finished later with one
command. Nothing ever needs a secret pasted into a chat with an AI.

## Commands
| Command | What it does |
|---|---|
| `0to1 setup` | Guided first run. Numbered steps ("Step 4 of 15"). Optional steps offer: **Enter** = set up now, **s** = skip for now, **?** = what is this. Re-running resumes: it shows done steps as done and asks only what is missing. |
| `0to1 setup --status` | The checklist at any time: each step done / skipped / not needed, with the exact command that finishes it. `--json` for agents. |
| `0to1 setup --plan --json` | For agents: every step, what it needs (secret names, config keys, bins), whether it is done, and the command to do it. Asks nothing, changes nothing. |
| `0to1 setup --yes` | Unattended: defaults + env values; optional steps without values are recorded as skipped (never fail). |
| `0to1 connect` | Lists every integration with its status. |
| `0to1 connect <service>` | Sets up one integration now (same questions as in setup). Services: `claude`, `import`, `packs`, `tavily`, `exa`, `obscura`, `venice` (alias `cheaptokens`: daily keys), `telegram`, `laptop` (bridge + handoff sync), `tailscale`, `openrouter`, `cursor`, `video`, `autostart`. `--skip` marks it skipped. Values for agents: `--from-env` reads the documented env var names; secrets are never taken from argv. |
| `0to1 open` | Prints (and on a laptop opens) the dashboard URL. |
| `0to1 deploy <user@host>` | Run on the laptop: installs Mission Control on a server (VPS) over SSH. Checks the key login and the prerequisites, copies the app (or `--from-web`), runs `0to1 setup --yes` there with the non-secret basics, offers to save `deploy.host` and to pair the laptop bridge. `--yes` never runs sudo. Secrets never travel through it. See docs/DEPLOY.md. |
| `0to1 import` | Step 6, guided (same as `0to1 connect import`). `--list [--json]` is read-only. Parts: `--from laptop [--chats] [--dry-run]`, `--private`, `--roles`, `--memory`, `--chats [--session <id>]`, `--undo`. Keys are never arguments. Unattended: `MC_IMPORT=local\|laptop`. See docs/IMPORT.md. |
| `0to1 packs list\|info\|add\|remove\|update\|private` | Step 8 (guided: `0to1 connect packs`). Community skill packs from their official sources; `--json` for agents. `add --git <url> --ref <tag>` installs your own pack. Unattended: `MC_PACKS=<ids>\|recommended\|none`. See docs/SKILL-PACKS.md. |

State: `<home>/state/setup.json` → `{ steps: { <id>: { status: 'done'|'skipped'|'pending', at } } }`.

## Steps (order and ids)
| # | id | Required | Content |
|---|---|---|---|
| 1 | `machine` | yes | Prerequisites check with install hints (node ≥ 22.13, git, tmux, claude; optional docker/uv, python3). |
| 2 | `basics` | yes | **Where it runs: this laptop, or a server (VPS)**; your name; timezone; dashboard address (127.0.0.1 default, warn on 0.0.0.0). From a laptop, `0to1 deploy <user@host>` installs onto a VPS over SSH. |
| 3 | `claude` | yes | Claude account: laptop → already logged in or run `claude`; server → `claude setup-token`, paste token hidden. |
| 4 | `autonomy` | yes | Let agents act without per-action approval (default yes; link docs/SECURITY.md). |
| 5 | `features` | yes | Pick modules (recommended preselected), one line each. |
| 6 | `import` | optional | **Your Claude Code setup**: inventory of ~/.claude (skills, agents, rules, CLAUDE.md, plugins, MCP servers) and the Claude Desktop app's MCP servers; on a server, copy them from the laptop; add chosen skills/MCP to private mode and agents to the role menu; fold project memories into shared memory; continue past conversations as dashboard chats. `0to1 import` / `0to1 connect import`. |
| 7 | `search` | optional | Web search and browsing: Tavily, Exa, Obscura. |
| 8 | `packs` | optional | **Skill packs**: community packs from their official sources (Claude Code plugin marketplaces or git repos), plus optional MCP servers. `0to1 packs list|add|remove|update`. |
| 9 | `cheap-models` | optional | Private / cheap models: Venice daily keys (cheaptokens) and/or paid key, or own endpoint. |
| 10 | `telegram` | optional | Phone control. |
| 11 | `laptop` | optional (server only) | Laptop bridge + handoff folder sync. |
| 12 | `remote` | optional (server only) | **Remote access with Tailscale**: guided install (consent; sudo once), `tailscale up`, `tailscale serve` for the dashboard on the tailnet (HTTPS); never Funnel/public. SSH-tunnel fallback documented. |
| 13 | `providers` | optional | OpenRouter, Cursor. |
| 14 | `autostart` | optional | Start on boot (systemd / launchd). |
| 15 | `finish` | yes | Doctor, checklist, dashboard URL, first chat / task suggestions. |

## Agent-driven setup rules (AGENTS.md + the `mission-control-setup` skill)
- An agent installs and configures with `0to1 setup --plan --json`, then `0to1 setup --yes` with non-secret
  values in env, then `0to1 connect <service>` per integration.
- **Secrets never pass through the agent.** For each key the agent asks the user to run the hidden-input
  command themselves (in Claude Code: `! 0to1 connect tavily`), or writes a handoff file with that command.
- The agent verifies with `0to1 setup --status --json` and `0to1 doctor --json`, and reports done/skipped.
