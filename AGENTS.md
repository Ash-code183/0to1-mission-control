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

It asks nothing and changes nothing. It lists all 12 steps. For each step: `id`, `required`,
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
| `MC_INSTALL_SERVICE=1` | Also install the boot service. Ask the user first |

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
  --why "Setup step 6 is open" \
  --step "Get a key at https://app.tavily.com. Then run this command and paste the key at the hidden prompt." \
  --server "0to1 connect tavily"
```

Then tell the user the file name. Do not wait in a loop; continue with the next integration.

| Service | Step | The user needs | Where to get it |
|---|---|---|---|
| `claude` | 3 (required) | Laptop: a Claude Code login. Server: a token from `claude setup-token` | The user runs `claude` (laptop) or `claude setup-token` on a machine with a browser |
| `tavily` | 6 | API key. Free plan: 1,000 credits a month | https://app.tavily.com |
| `exa` | 6 | API key | https://dashboard.exa.ai/api-keys |
| `obscura` | 6 | No key. It downloads one program (or a Docker image) | automatic; see "Resources" below |
| `venice` (alias `cheaptokens`) | 7 | A paid Venice key, and/or a daily key | https://venice.ai/settings/api · https://cheaptokens.ai/buy |
| `telegram` | 8 | Bot token, the user's Telegram ID, a group ID that starts with `-100` | @BotFather in Telegram. Steps: [ONBOARDING](docs/ONBOARDING.md#step-8-telegram-optional) |
| `laptop` | 9 (server only) | SSH from the server to the laptop | [ONBOARDING](docs/ONBOARDING.md#step-9-laptop-bridge-and-the-handoff-folder-optional) |
| `tailscale` | 9 | Nothing. It prints the steps; the user runs them | https://tailscale.com/download |
| `openrouter` | 10 | API key | https://openrouter.ai/keys |
| `cursor` | 10 | API key and the `cursor-agent` program | https://cursor.com/dashboard |
| `autostart` | 11 | A yes from the user | — |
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
- **Remote access** for a server: `sudo tailscale serve --bg <port>` (the user runs it) or an
  SSH tunnel. Steps: [ONBOARDING](docs/ONBOARDING.md#open-the-dashboard-from-another-device).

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
Mission Control runs at http://127.0.0.1:7777. 7 of 12 steps are done. 2 wait for you.

| Step | Status | Evidence or next command |
|---|---|---|
| 1 Machine | done | doctor: node 22.x, git, tmux, claude ok |
| 3 Claude account | done | setup --status |
| 6 Web search | waiting on you | handoff 2026-01-31-connect-tavily.txt (`0to1 connect tavily`) |
| 7 Private models | skipped | finish later: `0to1 connect venice` |
| 9 Laptop | not needed | this machine is the laptop |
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
| "Update" | `0to1 update` |

## Never

- Never run the dashboard as `root`, and never bind it to a public address.
- Never edit `~/.0to1/secrets/*` or `~/.0to1/state/setup.json` by hand.
- Never buy keys or credits, and never start paid generation, without the user's yes.
- Never move a user's work to a private model to get around a refusal of another model.
- Never delete the home folder (`~/.0to1`). `0to1 uninstall` keeps the data unless the user asks for `--purge`.
