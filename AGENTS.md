# AGENTS.md: set up 0to1 Mission Control for a user

You are an AI coding agent. A user asked you to install, configure or repair 0to1 Mission
Control on this machine. Follow this file. The human guide is [docs/ONBOARDING.md](docs/ONBOARDING.md).

**For the user.** Copy this prompt to your agent:

```
Set up 0to1 Mission Control on this machine using AGENTS.md.
Ask me before anything that costs money. Never ask me to paste a key into this chat.
```

## The four rules

1. **Secrets never pass through you.** Never ask the user to paste a key, a token or a password
   into the chat. Never put one on a command line, in a file, in a handoff or in your report.
   Never read or print `~/.0to1/secrets/*`.
2. **The user types each secret at a hidden prompt.** You give them the command. They run it.
3. **Ask first** before anything that costs money, runs `sudo`, opens a network port, or
   installs a boot service.
4. **Keep the dashboard on `127.0.0.1`.** It has no login and it can start shells. Never set
   `MC_BIND=0.0.0.0`. Never open its port in a firewall. Never use `tailscale funnel`.

**Roles.** For work inside Mission Control, use the **coder** role to build, fix or refactor.
Use the **reviewer** role on the branch before anyone merges. The planner writes the goal brief;
the orchestrator splits a large goal into tasks.

## The flow

```
1 check ─► 2 install ─► 3 plan ─► 4 unattended setup ─► 5 connect (user types keys) ─► 6 verify ─► 7 report
```

### 1. Check the machine

```bash
uname -sm
node --version      # needs 22.13 or newer
git --version
tmux -V
claude --version
```

- Supported: macOS and Linux. Use a normal user, not `root`.
- A program is missing: show the user the install command and ask before you run it.
  Commands are in [docs/ONBOARDING.md](docs/ONBOARDING.md#step-1-machine). Anything with `sudo`: the user runs it.
- Ask the user: is this their **laptop** or a **server**? What name and timezone do they want?
- The user is on the laptop and wants a server: see [`0to1 deploy`](#0to1-deploy-the-user-runs-it).

### 2. Install

```bash
curl -fsSL https://0to1.space/install.sh | bash -s -- --no-setup
```

Or from a clone of this repository: `bash install.sh --from . --no-setup`.

`--no-setup` installs the app and the `0to1` command only. If `0to1` is not found afterwards,
add `~/.local/bin` to `PATH`.

### 3. Read the plan

```bash
0to1 setup --plan --json
```

It asks nothing and changes nothing. It lists all 15 steps. For each step: `id`, `required`,
`status` (`done`, `skipped`, `pending`, `not-needed`), `value` and `cost` (one line each, for
the user), `needs` (secret names, setting keys with their environment variable, programs) and
`command` (the one command that finishes the step). Secret values never appear in it.

Use the plan as the source of truth. If it differs from this file, the plan is right.

### 4. Run the unattended setup

Pass **non-secret** values in the environment. Do not pass secrets here.

```bash
MC_OWNER_NAME="<name>" MC_TIMEZONE="<zone, for example Europe/Berlin>" MC_MACHINE=<laptop|server> \
  0to1 setup --yes
```

| Variable | Meaning |
|---|---|
| `MC_OWNER_NAME`, `MC_TIMEZONE` | The user's name and timezone |
| `MC_MACHINE` | `laptop` or `server` |
| `MC_PORT` | Dashboard port. Default 7777 |
| `MC_MODULES` | `default`, `all`, or a comma list of module ids |
| `MC_AUTONOMOUS` | `0` = agents wait for approval on each action. Default: `1` |
| `MC_INSTALL_SERVICE=1` | Also install the boot service. Ask the user first |
| `MC_IMPORT` | Step 6. `local` = fold the project memories of this machine into shared memory. `laptop` = also copy skills, agents, rules and `CLAUDE.md` from the laptop (nothing is replaced). Not set = skipped |
| `MC_PACKS` | Step 8. A comma list of pack ids, `recommended` or `none`. Not set = skipped. Ask the user which packs first |
| `MC_OBSCURA=1` | Step 7. Also install the Obscura browser |

`0to1 setup --yes` uses defaults for the rest. An optional step with no value is recorded as
**skipped**. It never fails for a missing optional value. The full variable list: `0to1 setup --help`.

Step 4 of setup (autonomy) defaults to **yes**: agents act without a click per action. Tell
the user this in one line and point to [docs/SECURITY.md](docs/SECURITY.md#agents). To set
"no": `0to1 config set agents.autonomous false`, then `0to1 setup --yes`.

### 5. Connect each integration: the user types the keys

Run `0to1 connect` to list every integration and its status. Then, for each one the user
wants, say what it gives and what it costs (the `value` and `cost` lines of the plan), and
hand over the command.

**In Claude Code**, ask the user to type the command with a leading `!`, so it runs in their
own terminal with a hidden prompt:

```
! 0to1 connect tavily
```

**In any other agent, or when the user is away,** write a handoff with the command:

```bash
0to1 handoff new "connect tavily" \
  --what "Add a Tavily key so agents can search the web" \
  --why "Setup step 7 is open" \
  --step "Get a key at https://app.tavily.com. Then run this command and paste the key at the hidden prompt." \
  --server "0to1 connect tavily"
```

Then tell the user the file name. Do not wait in a loop; continue with the next integration.

| Service | Step | The user needs | Where to get it |
|---|---|---|---|
| `claude` | 3 (required) | Laptop: a Claude Code login. Server: a token from `claude setup-token` | The user runs `claude` (laptop) or `claude setup-token` on a machine with a browser |
| `import` | 6 | Nothing. The user chooses what to bring in | [`0to1 import`](#0to1-import-the-users-claude-code-setup) |
| `tavily` | 7 | API key. Free plan: 1,000 credits a month | https://app.tavily.com |
| `exa` | 7 | API key | https://dashboard.exa.ai/api-keys |
| `obscura` | 7 | No key. It downloads one program (or a Docker image) | automatic; see "Resources" below |
| `packs` | 8 | Nothing. The user chooses the packs | [`0to1 packs`](#0to1-packs-skill-packs) |
| `venice` (alias `cheaptokens`) | 9 | A paid Venice key, and/or a daily key | https://venice.ai/settings/api · https://cheaptokens.ai/buy |
| `telegram` | 10 | Bot token, the user's Telegram ID, a group ID that starts with `-100` | @BotFather in Telegram. Steps: [ONBOARDING](docs/ONBOARDING.md#step-10-telegram-optional) |
| `laptop` | 11 (server only) | SSH from the server to the laptop | [ONBOARDING](docs/ONBOARDING.md#step-11-laptop-bridge-and-the-handoff-folder-optional) |
| `tailscale` | 12 (server only) | A yes for each `sudo` command, and a Tailscale login in the browser. Or the choice "SSH tunnel" | [`0to1 connect tailscale`](#0to1-connect-tailscale-sudo-only-with-the-users-yes) |
| `openrouter` | 13 | API key | https://openrouter.ai/keys |
| `cursor` | 13 | API key and the `cursor-agent` program | https://cursor.com/dashboard |
| `autostart` | 14 | A yes from the user | — |
| `video` | — | A paid Venice key. It downloads about 1.5 GB and generation costs money | [ONBOARDING](docs/ONBOARDING.md#the-video-crew-optional) |

Notes:

- **The Claude account is required.** Without it no agent can answer. On a server, the user
  runs `claude setup-token` on a machine with a browser, then runs `0to1 connect claude` on the
  server and pastes the token at the hidden prompt.
- **Non-secret values** you may pass yourself with `--from-env`. Example for the laptop bridge:
  `MC_LAPTOP_HOST=<name> MC_LAPTOP_USER=<user> 0to1 connect laptop --from-env`. Telegram IDs are
  not secret (`MC_TELEGRAM_OWNER_ID`, `MC_TELEGRAM_GROUP_ID`), but the bot token is.
- **`--from-env` and secrets.** `--from-env` reads a secret from its environment variable only
  when the user or their secret manager already put it there. Never write `NAME=<value> 0to1 connect …`
  yourself, and never `echo` or `export` a key. The variable names are in `0to1 connect --help`.
- **The user does not want an integration:** `0to1 connect <service> --skip`. Setup then stops asking.
- **CheapTokens** is an independent reseller of same-day Venice keys. A key stops at 00:00 UTC
  and unused balance is lost. Present it as an option, not as advice. Suggest a paid Venice key
  as the fallback that does not expire. The user buys. You do not.
- **Telegram:** one bot token has one reader. Do not reuse a token that another program uses.
- **Remote access** for a server: `0to1 connect tailscale` (Tailscale Serve, or the choice "SSH
  tunnel"). Rules for you: [below](#0to1-connect-tailscale-sudo-only-with-the-users-yes).
  Steps for the user: [ONBOARDING](docs/ONBOARDING.md#step-12-remote-access-tailscale-optional).

### More commands: import, packs, deploy, Tailscale

| Command | May you run it? |
|---|---|
| `0to1 import --list --json` | Yes. It reads only, and it never prints a key |
| `0to1 import` with other options | Only what the user chose. Never pass a secret |
| `0to1 packs list --json`, `0to1 packs info <id> --json` | Yes. They read only |
| `0to1 packs add <id>` | After the user chose the packs |
| `0to1 deploy <user@host>` | No. You prepare; the user runs it |
| `0to1 connect tailscale` | Yes, without a terminal: it then installs nothing and writes a handoff. `sudo` only with the user's yes |

#### `0to1 import`: the user's Claude Code setup

On the same machine, dashboard agents already use the user's `~/.claude`. Import adds the rest.
Guide for the user: [docs/IMPORT.md](docs/IMPORT.md).

```bash
0to1 import --list --json                  # read-only: skills, agents, plugins, MCP servers, memories, chats
0to1 import --memory --dry-run             # show which memory facts would be added
0to1 import --from laptop --dry-run        # server: show the copy plan, change nothing
```

- `--list --json` is safe for you. It shows names only: never a key, a header, an argument
  value or the query part of an address.
- **Never pass a secret.** An MCP server that needs a key: the user runs the command at a hidden
  prompt (`! 0to1 import --from laptop`), or later `! 0to1 secret set <NAME> tools`.
- Ask the user which parts they want. Then run that part with explicit names, for example
  `0to1 import --roles --agents <a,b>` or `0to1 import --private --skills <a,b> --mcp <c>`.
- Tell the user before `--private`: a tool that a private chat uses can see that chat.
- `0to1 import --chats --session <id>` continues one past conversation as a dashboard chat. The
  dashboard must run. The original conversation is not changed.
- Unattended: `MC_IMPORT=local` or `MC_IMPORT=laptop` with `0to1 setup --yes` or
  `0to1 connect import --from-env`. These add no roles, no private-mode tools, no plugins, no
  MCP servers and no chats.
- Undo the laptop copy: `0to1 import --undo --yes`. Ask the user first.

#### `0to1 packs`: skill packs

Packs are third-party skills, with their own licences. Guide: [docs/SKILL-PACKS.md](docs/SKILL-PACKS.md).

```bash
0to1 packs list --json          # every pack, and which ones are installed
0to1 packs add <id> [<id> ...]  # after the user chose
MC_PACKS=recommended 0to1 connect packs --from-env
```

- Show the user the list and let them choose. Do not add a pack they did not ask for.
- A pack from the user's own repository (`0to1 packs add --git <url> --ref <tag>`) asks "Do you
  trust this repository?". Add `--yes` only after the user said yes to that repository.
- `rea-mcp` adds about 115,000 tokens to every chat. Say so before you add it.
- A pack is not in private mode unless the user asks: `0to1 packs private <id> on`.

#### `0to1 deploy`: the user runs it

`0to1 deploy <user@host>` runs on the **laptop** and installs Mission Control on a server over
SSH. It can ask for a `sudo` yes on the server and it offers to pair the laptop bridge, so the
user runs it. Guide: [docs/DEPLOY.md](docs/DEPLOY.md).

1. You may prepare: check the key login with `ssh -o BatchMode=yes <user@host> true`. It must
   not ask for a password. If it fails, the user runs `ssh-copy-id <user@host>`.
2. The user runs: `! 0to1 deploy <user@host>` (add `--port <n>` for another SSH port).
3. The user finishes on the server and types the Claude token and keys there, hidden:
   `ssh -t <user@host> 0to1 setup`.

`0to1 deploy` sends no key and no token. Never add one to its command line or environment.

#### `0to1 connect tailscale`: sudo only with the user's yes

On a server it shares the dashboard on the user's private network (`tailscale serve`). It never
uses Funnel.

- **You run it without a terminal:** it installs nothing and runs no `sudo`. It writes the open
  commands into a handoff note and the step stays `pending`. Tell the user the file name
  (`0to1 handoff list`).
- **The user is in the chat:** ask them to run `! 0to1 connect tailscale`. It asks before each
  part: the official installer, `sudo tailscale up` (a login link), `sudo tailscale serve --bg <port>`.
- **Never run those three commands yourself** unless the user said yes to that exact command.
  Otherwise hand off.
- **No Tailscale:** the user answers `ssh-tunnel` in the same command. Nothing is installed.
  On the laptop: `ssh -N -L <port>:127.0.0.1:<port> <user>@<server>`.
- `0to1 setup --yes` does not run this step. It stays open until one of the above.
- Verify: `0to1 doctor --json` has the checks `remote: tailscale` and `remote: serve` (with the
  bridge module on). `remote: funnel` appears only as a failure; its fix is `sudo tailscale funnel reset`
  and the user runs it. `0to1 config get remote.url` prints the address.

### 6. Start and verify

```bash
0to1 start
0to1 setup --status --json     # every step: done / skipped / pending / not-needed
0to1 doctor --json             # each check: name, ok, detail, fix
0to1 open                      # prints the dashboard address
```

- `complete: true` in the status means every required step is done.
- For each failed doctor check, run its `fix` line if it is safe and needs no secret and no
  `sudo`. Otherwise give it to the user.
- Do not say "done" for a step that you did not see as `done` in the status output.

### 7. Report

Put the result first. Then one table. Example:

```
Mission Control runs at http://127.0.0.1:7777. 8 of 15 steps are done. 2 wait for you.

| Step | Status | Evidence or next command |
|---|---|---|
| 1 Machine | done | doctor: node 22.x, git, tmux, claude ok |
| 3 Claude account | done | setup --status |
| 7 Web search | waiting on you | handoff 2026-01-31-connect-tavily.txt (`0to1 connect tavily`) |
| 9 Private models | skipped | finish later: `0to1 connect venice` |
| 11 Laptop | not needed | this machine is the laptop |
| 12 Remote access | not needed | this machine is a laptop |
```

List every skipped step with its command. Write "not verified" next to anything you could not check.

## Resources: which browser tool an agent uses

Mission Control can give agents three ways to use the web. Pick by the job.

| Job | Tool |
|---|---|
| Read or extract many public pages fast; a server with little memory; a page that blocks plain headless Chrome | **Obscura** (`0to1 connect obscura`) |
| Test your own app's UI; exact screenshots of your own app | **Playwright** (tools module) |
| A login, a CAPTCHA, or the user must watch | The **headed browser on the laptop** (bridge module: `0to1 bridge browser open`) |

[Obscura](https://github.com/h4ckf0r0day/obscura) is an open-source headless browser for AI
agents (Apache-2.0). It has no Chromium process. It gives agents an MCP server with
`browser_*` tools (navigate, markdown, extract, links, search, snapshot, click, fill,
screenshot, pdf) and a CDP server that Playwright can connect to.

- Set up: `0to1 connect obscura`. No key. It downloads the pinned release for this machine,
  checks it against the release's SHA256SUMS file, and installs `~/.0to1/bin/obscura`. If the
  native program cannot run here (it needs glibc 2.35 or newer), it uses the official Docker
  image, pinned by digest. That path needs Docker.
- Command line: `obscura fetch https://example.com --dump text` and `obscura scrape <url> <url>…`.
- The Docker build cannot reach `localhost` of the host. For a local app, use Playwright.
- **Stealth mode** (`--stealth`) is only for public pages that block headless browsers. Never
  use it to get past a login, a paywall, a CAPTCHA, a rate limit, or a site's terms.

## Later changes and repairs

| The user says | You run |
|---|---|
| "Connect Telegram" (or any service) | Step 5 for that one service |
| "What is set up?" | `0to1 setup --status` and `0to1 connect` |
| "Something is broken" | `0to1 doctor --json`, `0to1 status`, `0to1 logs` |
| "Change my settings" | `0to1 setup --reconfigure` (the user answers), or `0to1 config set <key> <value>` |
| "Rotate a key" | The user runs `0to1 connect <service>` again |
| "Use my Claude Code skills / agents / chats" | `0to1 import --list --json`, then the part the user chose |
| "Add a skill pack" | `0to1 packs list --json`, then `0to1 packs add <id>` |
| "Move it to a server" | Prepare; the user runs `0to1 deploy <user@host>` |
| "Open it from my phone" | `0to1 connect tailscale` (the user answers; `sudo` needs their yes) |
| "Update" | `0to1 update` |

## Never

- Never run the dashboard as `root`, and never bind it to a public address.
- Never run `tailscale funnel`. Never run `sudo` without the user's yes for that command.
- Never pass a secret to `0to1 import`, `0to1 deploy` or any other command.
- Never edit `~/.0to1/secrets/*` or `~/.0to1/state/setup.json` by hand.
- Never buy keys or credits, and never start paid generation, without the user's yes.
- Never move a user's work to a private model to get around a refusal of another model.
- Never delete the home folder (`~/.0to1`). `0to1 uninstall` keeps the data unless the user asks for `--purge`.
