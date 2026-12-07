---
name: mission-control-setup
description: Use when the user asks to install, set up, configure, connect a service to, or fix the setup of 0to1 Mission Control - for example "connect Telegram", "add a Tavily key", "add a daily Venice key", "set up the laptop bridge", "add Obscura", "import my Claude Code skills or chats", "add a skill pack", "move it to a VPS", "open the dashboard from my phone", "set up Tailscale", "what is still not set up", "start on boot", or "doctor shows a problem". Drives `0to1 setup`, `0to1 connect`, `0to1 import` and `0to1 packs` without ever seeing a secret.
---

# Set up or finish Mission Control

Setup has 15 steps. Optional steps can be skipped and finished later. Your job: find what is
open, do the parts that need no secret, and hand the user one command for each secret.

## Rules

1. **Secrets never pass through you.** Never ask for a key in the chat. Never put a key on a
   command line, in a file, in a handoff or in a report. Never read `~/.0to1/secrets/*`.
2. **The user types each secret** at the hidden prompt of `0to1 connect <service>`.
3. **Ask first** before anything that costs money, needs `sudo`, opens a port, or installs a boot service.
4. **Keep the dashboard on `127.0.0.1`.** No `0.0.0.0`, no open firewall port, no `tailscale funnel`.

**Roles.** Use the **coder** role to build, fix or refactor. Use the **reviewer** role on the
branch before anyone merges.

## Steps

1. **See the state.**
   ```
   0to1 setup --status --json     # each step: done | skipped | pending | not-needed, and its command
   0to1 setup --plan --json       # what each step needs: secret names, settings, programs, value, cost
   0to1 connect                   # each integration and its status
   ```
   These ask nothing and change nothing. Secret values never appear in them.
2. **Tell the user what the step gives and costs.** Use the `value` and `cost` lines of the plan.
3. **Hand over the command.**
   - The user is in this chat (Claude Code): ask them to type it with a leading `!`:
     ```
     ! 0to1 connect telegram
     ```
   - The user is away, or the terminal has no prompt: write a handoff with the `handoff` skill.
     ```
     0to1 handoff new "connect telegram" \
       --what "Connect Telegram to Mission Control" \
       --why "You asked for phone control" \
       --step "Run this command. Paste the bot token at the hidden prompt, then type your user ID and the group ID." \
       --server "0to1 connect telegram"
     ```
     Say: "waiting on you: <file name>". Go on with other work.
4. **Non-secret values** you may set yourself: `0to1 config set <key> <value>`, or
   `0to1 connect <service> --from-env` with non-secret variables (for example `MC_LAPTOP_HOST`).
   Use `--from-env` for a secret only when the user already put it in the environment. Never
   write `NAME=<value>` yourself.
5. **Apply.** If the dashboard runs and the command did not restart it: `0to1 restart`.
6. **Verify.** `0to1 setup --status --json` shows the step as `done`. `0to1 doctor --json` has
   no failed check for it. Do not say "done" before you saw both.
7. **Report.** Result first, then a table: step, status, evidence or next command. List each
   skipped step with the command that finishes it.

## Services

| Service | The user needs | Get it at | Check |
|---|---|---|---|
| `claude` | Laptop: Claude Code login. Server: token from `claude setup-token` | run on a machine with a browser | `0to1 doctor` |
| `import` | nothing; the user chooses the parts | see "More commands" | `0to1 import --list` |
| `packs` | nothing; the user chooses the packs | see "More commands" | `0to1 packs list` |
| `tavily` | API key (free plan: 1,000 credits a month) | https://app.tavily.com | `0to1 secret list` |
| `exa` | API key | https://dashboard.exa.ai/api-keys | `0to1 secret list` |
| `obscura` | nothing (a download; Docker if the native program cannot run) | automatic | `0to1 doctor` |
| `venice` / `cheaptokens` | paid Venice key and/or a daily key | https://venice.ai/settings/api · https://cheaptokens.ai/buy | `0to1 keys list`, `0to1 private status` |
| `telegram` | bot token (@BotFather), user ID, group ID (starts with `-100`) | Telegram app | `0to1 ops test-alert` |
| `laptop` | SSH from the server to the laptop (Tailscale is the easy way) | `0to1 connect laptop` offers the Tailscale setup first | `0to1 bridge status` |
| `tailscale` (server) | a yes for each `sudo` command and a Tailscale login; or the choice `ssh-tunnel` | see "More commands" | `0to1 doctor`, `0to1 config get remote.url` |
| `openrouter` | API key | https://openrouter.ai/keys | `0to1 models` |
| `cursor` | API key, `cursor-agent` program | https://cursor.com/dashboard | `0to1 doctor` |
| `autostart` | a yes | — | `0to1 service status` |
| `video` | paid Venice key; about 1.5 GB download; generation costs money | — | `0to1 doctor` |

`0to1 connect <service> --skip` records "skipped", so setup stops asking.
Full steps for the user: `docs/ONBOARDING.md` in the Mission Control app folder (`~/.0to1/app`).

## More commands

| Command | Rule for you |
|---|---|
| `0to1 import --list --json` | Safe: it reads only and never prints a key. Run it to see the user's skills, agents, plugins, MCP servers, memories and past chats |
| `0to1 import --private` / `--roles` / `--memory` / `--chats` / `--from laptop` | Run only the part the user chose, with explicit names (`--agents a,b`, `--skills a,b`, `--mcp a`, `--session <id>`). **Never pass a secret.** A key for an MCP server: the user types it (`! 0to1 import --from laptop`, or `! 0to1 secret set <NAME> tools`) |
| `0to1 packs list --json` | Safe: it reads only |
| `0to1 packs add <id>` | After the user chose the pack. Packs are third-party skills. `--git <url> --ref <tag> --yes` only after the user said they trust that repository |
| `0to1 deploy <user@host>` | Runs on the laptop and installs on a server over SSH. You may prepare (`ssh -o BatchMode=yes <user@host> true` must not ask for a password). **The user runs it:** `! 0to1 deploy <user@host>`. Then the user types the token and keys on the server: `ssh -t <user@host> 0to1 setup` |
| `0to1 connect tailscale` | Without a terminal it installs nothing, runs no `sudo`, and writes a handoff note: tell the user the file name. With the user in the chat: `! 0to1 connect tailscale`; it asks before the installer, `sudo tailscale up` and `sudo tailscale serve --bg <port>`. Never run those yourself without the user's yes for that command. Otherwise hand off |

Guides in the app folder (`~/.0to1/app/docs`): `IMPORT.md`, `SKILL-PACKS.md`, `DEPLOY.md`.

## Facts to tell the user

- **Daily keys (CheapTokens)** are same-day Venice keys from an independent reseller. A key
  stops at 00:00 UTC and unused balance is lost. It is an option, not advice. A paid Venice key
  does not expire: suggest it as the fallback. The user buys; you do not.
- **Telegram:** one bot token has one reader. Never reuse a token that another program uses.
- **Remote access:** `0to1 connect tailscale` on the server. It sets up Tailscale Serve after
  the user's yes to each `sudo` command, or records the choice `ssh-tunnel`. It never uses
  Funnel, and `0to1 doctor` fails when Funnel is on.
- **Import:** on the same machine, dashboard agents already use the user's `~/.claude`. A tool
  that a private chat uses can see that chat.
- **Autonomy:** `agents.autonomous true` lets agents act without a click per action. Change it
  with `0to1 config set agents.autonomous false`, then `0to1 setup --yes`.

## Browser tools: which one

| Job | Tool |
|---|---|
| Read or extract many public pages fast; low-memory server; page blocks plain headless Chrome | Obscura (`obscura fetch <url> --dump text`, `obscura scrape <url> <url>…`, or its `browser_*` MCP tools) |
| Test the UI of your own app; exact screenshots of your own app | Playwright |
| Login, CAPTCHA, or the user must watch | The laptop's headed browser (`0to1 bridge browser open`) |

Obscura's stealth mode is only for public pages that block headless browsers. Never use it to
get past a login, a paywall, a CAPTCHA, a rate limit, or a site's terms. Its Docker build
cannot reach `localhost` of the host.

## Common mistakes

| Mistake | Do this |
|---|---|
| "Paste your key here and I will add it" | Give the `! 0to1 connect <service>` command |
| `TAVILY_API_KEY=… 0to1 connect tavily` typed by you | Never. The user types the key at the hidden prompt |
| A handoff that holds the key | A handoff holds the command only |
| "Done" after the command ran | "Done" after `setup --status` shows `done` |
| Binding to `0.0.0.0` so the phone can reach it | `0to1 connect tailscale` (Tailscale Serve) or an SSH tunnel |
| `sudo tailscale up` run by you without a yes | The user runs `! 0to1 connect tailscale`, or you write a handoff |
| `0to1 deploy` run by you | The user runs it; you prepare and verify |
