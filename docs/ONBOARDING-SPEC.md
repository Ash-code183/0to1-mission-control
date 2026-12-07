# Onboarding spec (contract for the setup CLI, the docs and the agent instructions)

Goal: a first-time user, or an AI agent working for them, gets from nothing to a working
dashboard in one guided pass. Every optional step can be skipped and finished later with one
command. Nothing ever needs a secret pasted into a chat with an AI.

## Commands
| Command | What it does |
|---|---|
| `0to1 setup` | Guided first run. Numbered steps ("Step 4 of 12"). Optional steps offer: **Enter** = set up now, **s** = skip for now, **?** = what is this. Re-running resumes: it shows done steps as done and asks only what is missing. |
| `0to1 setup --status` | The checklist at any time: each step done / skipped / not needed, with the exact command that finishes it. `--json` for agents. |
| `0to1 setup --plan --json` | For agents: every step, what it needs (secret names, config keys, bins), whether it is done, and the command to do it. Asks nothing, changes nothing. |
| `0to1 setup --yes` | Unattended: defaults + env values; optional steps without values are recorded as skipped (never fail). |
| `0to1 connect` | Lists every integration with its status. |
| `0to1 connect <service>` | Sets up one integration now (same questions as in setup). Services: `claude`, `tavily`, `exa`, `venice` (alias `cheaptokens`: daily keys), `telegram`, `laptop` (bridge + handoff sync), `tailscale`, `openrouter`, `cursor`, `video`, `autostart`. `--skip` marks it skipped. Values for agents: `--from-env` reads the documented env var names; secrets are never taken from argv. |
| `0to1 open` | Prints (and on a laptop opens) the dashboard URL. |

State: `<home>/state/setup.json` → `{ steps: { <id>: { status: 'done'|'skipped'|'pending', at } } }`.

## Steps (order and ids)
| # | id | Required | Content |
|---|---|---|---|
| 1 | `machine` | yes | Prerequisites check with install hints (node ≥ 22.13, git, tmux, claude; optional docker/uv, python3). |
| 2 | `basics` | yes | Laptop or server; your name; timezone; dashboard address (127.0.0.1 default, warn on 0.0.0.0). |
| 3 | `claude` | yes | Claude account: laptop → already logged in (`claude` works) or run `claude` to log in; server → `claude setup-token`, paste token hidden. |
| 4 | `autonomy` | yes | Let agents act without per-action approval (default yes; link docs/SECURITY.md). |
| 5 | `features` | yes | Pick modules (recommended preselected), one line each. |
| 6 | `search` | optional | Web search for agents: Tavily key (free tier), Exa key. Skip = agents have no web search MCP. |
| 7 | `cheap-models` | optional | Private / cheap models: Venice daily keys (cheaptokens) and/or Venice paid key, or your own OpenAI-compatible endpoint. Starts the private proxy. |
| 8 | `telegram` | optional | Phone control: create bot with @BotFather, token (hidden), your user ID, forum group ID; test message. |
| 9 | `laptop` | optional | Laptop bridge + handoff folder sync (`~/Desktop/0to1` on the laptop); optional Tailscale for a server. |
| 10 | `providers` | optional | More models: OpenRouter key, Cursor key. |
| 11 | `autostart` | optional | Start on boot (systemd / launchd). |
| 12 | `finish` | yes | Doctor, the checklist, dashboard URL, "your first chat" and "your first task" suggestions. |

Every optional step prints one line of value first ("Agents can search the web. Free tier: 1,000 searches a month.") and the cost if any.

## Agent-driven setup rules (AGENTS.md + the `mission-control-setup` skill)
- An agent installs and configures with `0to1 setup --plan --json`, then `0to1 setup --yes` with non-secret
  values in env, then `0to1 connect <service>` per integration.
- **Secrets never pass through the agent.** For each key the agent asks the user to run the hidden-input
  command themselves (in Claude Code: `! 0to1 connect tavily`), or writes a handoff file with that command.
- The agent verifies with `0to1 setup --status --json` and `0to1 doctor --json`, and reports done/skipped.
