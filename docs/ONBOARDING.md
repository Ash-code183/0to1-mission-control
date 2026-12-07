# Onboarding

This guide takes you from nothing to a working dashboard and a first task. Setup is one guided
pass of 15 steps. Six steps are required and quick. Nine are optional: you can skip each one
and finish it later with one command.

**Rule for every key in this guide:** type it at the hidden prompt of a `0to1` command. Never
paste a key into a chat with an AI agent, a file, or a command line.

Words used here: **home folder** = `~/.0to1` (your settings and data). **The dashboard** = the
web page of Mission Control. **Laptop** = the machine with your screen and browser.
**Server** = a machine you reach over SSH.

- [Install](#install)
- [How the guided setup works](#how-the-guided-setup-works)
- Steps: [1 Machine](#step-1-machine) · [2 Basics](#step-2-basics) · [3 Claude account](#step-3-claude-account) ·
  [4 Autonomy](#step-4-autonomy) · [5 Features](#step-5-features) ·
  [6 Your Claude Code setup](#step-6-your-claude-code-setup-optional) ·
  [7 Web search and browsing](#step-7-web-search-and-browsing-optional) · [8 Skill packs](#step-8-skill-packs-optional) ·
  [9 Private and cheap models](#step-9-private-and-cheap-models-optional) · [10 Telegram](#step-10-telegram-optional) ·
  [11 Laptop](#step-11-laptop-bridge-and-the-handoff-folder-optional) ·
  [12 Remote access](#step-12-remote-access-tailscale-optional) · [13 More models](#step-13-more-models-optional) ·
  [14 Start on boot](#step-14-start-on-boot-optional) · [15 Finish](#step-15-finish)
- [Open the dashboard from another device](#open-the-dashboard-from-another-device)
- [The video crew](#the-video-crew-optional)
- [First chat, first task, first schedule](#first-chat-first-task-first-schedule)
- [Everyday commands](#everyday-commands)
- [Link check](#link-check)

Want an AI agent to do this for you? Give it [AGENTS.md](../AGENTS.md).

---

## Install

**Laptop (macOS or Linux)**

```bash
curl -fsSL https://0to1.space/install.sh | bash
```

**Server (Ubuntu or Debian).** Use a normal user, not `root`. Agents run shell commands as this user.

```bash
curl -fsSL https://0to1.space/install.sh | bash
```

**From a git clone (both)**

```bash
git clone https://github.com/Ash-code183/0to1-mission-control
cd 0to1-mission-control
bash install.sh --from .
```

The installer copies the app to `~/.0to1/app`, puts the `0to1` command in `~/.local/bin`, and
starts the guided setup. To install without the setup: add `--no-setup`, then run `0to1 setup`
when you are ready.

**From your laptop onto a server.** If Mission Control is already on your laptop, one command
installs it on a server over SSH:

```bash
0to1 deploy <user@host>
```

It sends no key and no token. You type those on the server afterwards. Laptop or server, what
the server needs, and every option: [DEPLOY.md](DEPLOY.md).

## How the guided setup works

```
0to1 setup
   │
   ├─ required steps 1–5 ──► always run
   ├─ optional steps 6–14 ─► Enter = set up now · s = skip for now · ? = what is this
   └─ step 15 ─────────────► health check, checklist, dashboard address
```

- Each step shows its number ("Step 4 of 15").
- Each optional step first prints one line that says what you get, and the cost if there is one.
- You can stop with Ctrl+C. Run `0to1 setup` again: finished steps show as done, and setup asks
  only for what is missing.

| Command | What it does |
|---|---|
| `0to1 setup` | The guided run. Run it again to resume |
| `0to1 setup --status` | The checklist: each step done, skipped, to do or not needed, with the command that finishes it |
| `0to1 setup --reconfigure` | Ask every question again. Your current values are the defaults |
| `0to1 setup --yes` | Ask nothing. Use defaults and environment values. Optional steps with no value are recorded as skipped |
| `0to1 connect` | List every integration with its status |
| `0to1 connect <service>` | Set up one integration now. Same questions as in setup |
| `0to1 connect <service> --skip` | Record it as skipped, so setup stops asking |
| `0to1 open` | Print the dashboard address. On a laptop it also opens the browser |

Services: `claude`, `import`, `packs`, `tavily`, `exa`, `obscura`, `venice` (alias `cheaptokens`),
`telegram`, `laptop`, `tailscale`, `openrouter`, `cursor`, `video`, `autostart`.

Three more commands belong to single steps:

| Command | Step | What it does |
|---|---|---|
| `0to1 deploy <user@host>` | 2 | Run it on your laptop. It installs Mission Control on a server over SSH ([DEPLOY.md](DEPLOY.md)) |
| `0to1 import` | 6 | Bring in your Claude Code setup. The same as `0to1 connect import` ([IMPORT.md](IMPORT.md)) |
| `0to1 packs list` / `add` / `remove` / `update` | 8 | Community skill packs ([SKILL-PACKS.md](SKILL-PACKS.md)) |

Setup keeps its state in `~/.0to1/state/setup.json`. A step also counts as done when its result
is on disk. So a key that you add with `0to1 secret set` finishes its step too.

---

## Step 1: Machine

**What it does.** It checks the programs that Mission Control needs and prints an install hint
for each missing one. Needed: Node.js 22.13 or newer, `git`, `tmux`, Claude Code (`claude`).
Optional: Docker or `uv` (the private-model proxy uses one of them), `python3`.

**Why it matters.** Each agent is a Claude Code process in a `tmux` session. Task agents work in
git worktrees.

**What to do**

1. Read the list. A line with `✓` is fine.
2. For each missing program, run the hint that setup prints. The usual commands:

   | Program | macOS | Ubuntu or Debian |
   |---|---|---|
   | Node.js 22 | `brew install node@22` | `curl -fsSL https://deb.nodesource.com/setup_22.x \| sudo -E bash -` then `sudo apt install -y nodejs` |
   | git, tmux | `brew install git tmux` | `sudo apt install -y git tmux curl python3 python3-venv zip` |
   | Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash` | the same |

3. Run `0to1 setup` again.

**Cost.** Free. **Skip.** Not possible: the step is required.
**Check.** `0to1 doctor` shows `ok` for node, git, tmux and the claude CLI.

## Step 2: Basics

**What it does.** It asks where Mission Control runs (this laptop, or a server), your name,
your timezone, and the address and port the dashboard listens on.

**Why it matters.** A laptop is free and private, but agents stop when it sleeps. A server
(VPS) runs all day and you reach it from your phone. Agents use your name and timezone in
reports and schedules. The address decides who can reach the dashboard.

**What to do**

1. Answer `laptop` or `server`. Setup shows what it detected as the default. The comparison
   table is in [DEPLOY.md](DEPLOY.md#laptop-or-vps).
2. Type your name. Press Enter to accept the detected timezone, or type one such as `Europe/Berlin`.
3. Keep the address `127.0.0.1`. Setup warns you if you type `0.0.0.0`: the dashboard has no
   login and it can start shells, so `0.0.0.0` gives a shell to everyone on the network.
4. Press Enter to keep port 7777.

**You are on the laptop but want a server?** Finish setup here, then run
`0to1 deploy <user@host>` from the laptop. Steps: [DEPLOY.md](DEPLOY.md#deploy-from-your-laptop).

**Cost.** Free. **Skip.** Not possible. Press Enter at each question to take the defaults.
**Change later.** `0to1 config set owner.name "<name>"`, `owner.timezone`, `server.port`, then `0to1 restart`.
**Check.** `0to1 config list`.

## Step 3: Claude account

**What it does.** It connects your Claude account, so agents can use your Claude plan.

**Why it matters.** No account, no agents. Everything else in the dashboard still opens, but a
chat or task cannot answer.

**You need** a Claude plan that includes Claude Code. For the token on a server, Anthropic's
documentation names the Pro, Max, Team and Enterprise plans.

### On a laptop: your normal login

1. If `claude` already works in your terminal, setup sees that and marks the step done.
2. If not, start Claude Code: `claude`.
3. Finish the sign-in in the browser. Then type `/exit`.
4. Run `0to1 setup` again, or `0to1 connect claude`.

### On a server: a token

A server has no browser, so it uses a long-lived token.

1. On a machine with a browser (your laptop), run:
   ```bash
   claude setup-token
   ```
2. Approve the access in the browser. The command prints a token. The token is valid for one year.
3. On the server, when setup asks for the token, paste it. The input is hidden. Setup stores it
   as the secret `CLAUDE_CODE_OAUTH_TOKEN` (scope `core`, file mode 0600).

Do not paste the token into a chat or a file. To copy it between machines, use your clipboard
over SSH, not a messenger.

**Cost.** Your Claude plan. Mission Control adds no charge.
**Skip.** Setup lets you continue, but the step stays "to do" and agents cannot run.
**Finish later.** `0to1 connect claude`. To replace the token: run it again.
**Check.** `0to1 doctor`. Then start a chat and ask "Say hello".

Source: [Claude Code authentication](https://code.claude.com/docs/en/authentication).

## Step 4: Autonomy

**What it does.** It asks one question: "Let agents work without asking for each action?"

**Why it matters.** Agents run in background terminals. With **yes** (the default) they edit
files and run commands as your user, inside their task folder, without a click for each action.
With **no**, each agent waits for your approval on every tool use, in its dashboard terminal.

**What to do**

1. Read [SECURITY.md](SECURITY.md#agents) first if this is a server or a machine with sensitive data.
2. Answer yes or no.

**Cost.** Free. **Skip.** Not possible. Enter takes the default (yes).
**Change later.** `0to1 config set agents.autonomous false`, then `0to1 setup`.
**Check.** `0to1 config get agents.autonomous`.

## Step 5: Features

**What it does.** It shows every module with one line each. The recommended ones are selected.

**Why it matters.** A module that is off adds nothing to your machine and asks for no key.

**What to do**

1. Press Enter to accept the recommended set.
2. Or turn single modules on and off. The list with each module's purpose is in the
   [README](../README.md#modules).

Telegram, the laptop bridge and the video crew are off at first. Their own steps (10, 11) or
`0to1 connect video` turn them on.

**Cost.** Free. **Skip.** Not possible. Enter takes the recommended set.
**Change later.** `0to1 setup --reconfigure`.
**Check.** `0to1 config get modules.enabled`.

---

## Step 6: Your Claude Code setup (optional)

**What you get.** Mission Control uses what you already have in Claude Code: skills, agents,
rules, `CLAUDE.md`, plugins, MCP servers, project memories and past conversations.

**On the same machine you need to do nothing.** Dashboard agents run with your own `~/.claude`.
They already have your skills, agents, rules, `CLAUDE.md`, plugins and MCP servers. This step
shows that list and adds the parts that are not automatic.

**What to do**

1. In setup, press Enter on this step. Or later: `0to1 import` (the same as `0to1 connect import`).
2. Read the list of what it found.
3. Answer one question per part. You can skip each part.

| Part | What it does | The command for this part alone |
|---|---|---|
| The list | Shows your skills, agents, rules, plugins, MCP servers, memory folders and newest conversations. It changes nothing | `0to1 import --list` |
| Copy from your laptop | For a server install. It copies your setup from the laptop over SSH. It never replaces a file that exists | `0to1 import --from laptop` |
| Private mode | Private chats do not see `~/.claude`. Choose the skills and MCP servers they may use | `0to1 import --private` |
| Role menu | Your own agents appear in the dashboard's role menu | `0to1 import --roles` |
| Memory | Folds the facts of your project memories into the shared memory of all chats | `0to1 import --memory` |
| Past chats | Continues a past conversation as a dashboard chat. The dashboard must run | `0to1 import --chats` |

Things to know:

- The copy from the laptop needs the laptop bridge ([step 11](#step-11-laptop-bridge-and-the-handoff-folder-optional)).
  On a first run, finish step 11, then run `0to1 import --from laptop`. Add `--dry-run` to see
  the plan first.
- A continued chat is a copy with a new session id. The original conversation is not changed.
- The list never shows a key. When an MCP server needs a key, the command asks for it at a
  hidden prompt and puts it in the secret store.
- A tool that a private chat uses can see that chat. Pick only tools you trust.
- Take the laptop copy back with `0to1 import --undo`.

**Cost.** Free. Nothing leaves your machines. The laptop copy goes over your own SSH connection.
**Skip.** Press `s`. On the same machine your setup still works in normal chats.
**Finish later.** `0to1 import`.
**Check.** `0to1 import --list`. A new role shows in the role menu after `0to1 restart`.

Every option, and what `--yes` does with `MC_IMPORT`: [IMPORT.md](IMPORT.md).

## Step 7: Web search and browsing (optional)

**What you get.** Agents can search the web. Without this step, agents have no web search tool.

There are two search services and one optional browser. Tavily alone is enough to start.

### Tavily (start here)

General web search: facts, news, versions, error messages.

1. Open https://app.tavily.com and sign up.
2. Copy your API key from the dashboard.
3. In setup, press Enter on this step. Or later: `0to1 connect tavily`.
4. Paste the key at the hidden prompt.

**Cost.** The free plan gives 1,000 API credits a month.

### Exa (optional second search)

Search by meaning: "pages like this one", code examples, companies.

1. Open https://dashboard.exa.ai/api-keys and sign up.
2. Make an API key and copy it.
3. Run `0to1 connect exa`. Paste the key at the hidden prompt.

**Cost.** Exa's pricing page lists $10 of free credits on sign-up. After that you pay per search.
Read https://exa.ai/pricing before you rely on it.

### Obscura (optional fast browser for agents)

[Obscura](https://github.com/h4ckf0r0day/obscura) is an open-source headless browser made for
AI agents (Apache-2.0). It runs pages with the V8 JavaScript engine and has no Chromium
process. Its own benchmarks report page loads about 10 times faster than Chrome. Agents get 38
`browser_*` tools from it (navigate, markdown, extract, links, search, snapshot, click, fill,
screenshot, pdf, and more). It also has a CDP server, so Playwright and Puppeteer can connect to it.

1. In setup, say yes to Obscura on this step. Or later: `0to1 connect obscura`.
2. There is no key and no account.

What the command does:

- It downloads the pinned release (v0.2.8) for your system, checks the file against the
  release's `SHA256SUMS`, and installs `~/.0to1/bin/obscura`.
- If the native program cannot run on your system, it uses the official Docker image, pinned
  by digest. That path needs Docker. The native program needs glibc 2.35 or newer; Amazon
  Linux 2023 and RHEL 9 have 2.34.
- It registers Obscura as a tool for agents in normal sessions, and adds it to private mode.
  In private mode the Anthropic, Claude and telemetry hosts stay blocked for it too.

**Which browser does an agent use?**

| Job | Tool |
|---|---|
| Read or extract many public pages fast; a server with little memory; a page that blocks plain headless Chrome | Obscura |
| Test the UI of your own app; exact screenshots of your own app | Playwright |
| A login, a CAPTCHA, or you must watch | The headed browser on your laptop ([step 11](#step-11-laptop-bridge-and-the-handoff-folder-optional)) |

You can also use it yourself:

```bash
obscura fetch https://example.com --dump text
obscura scrape https://example.com https://example.org
```

Limits and rules:

- The Docker build cannot reach `localhost` of your machine. For a local app, use Playwright.
- Obscura has a stealth mode (`--stealth`: less browser fingerprint, trackers blocked). Agents
  use it only for public pages that block headless browsers. They never use it to get past a
  login, a paywall, a CAPTCHA, a rate limit, or a site's terms.

**Cost.** Free. One download.

**Skip.** Press `s`. **Finish later.** `0to1 connect tavily` / `0to1 connect exa` / `0to1 connect obscura`.
**Check.** `0to1 secret list` shows `TAVILY_API_KEY` (names only, never values). `0to1 doctor`
reports the search tools. Then ask a chat: "Search the web for the newest Node.js LTS version."

Both keys are stored in the `tools` scope. An agent's own environment does not hold them; only
the search tool process does.

## Step 8: Skill packs (optional)

**What you get.** Community skill packs for your agents: planning, reviews, frontend design,
SEO and more. A pack is a set of skills, agents or commands that another author made for
Claude Code.

Mission Control does not ship these packs. It downloads a pack from its official source only
when you add it. Each pack keeps its author's licence.

**What to do**

1. In setup, press Enter on this step. It shows the list of packs.
2. Press Enter for the recommended set (`superpowers`, `frontend-design`, `code-review`).
   Or type the numbers or ids of the packs you want. Type `none` for no pack.
3. Later, add or remove single packs:
   ```bash
   0to1 packs list            # every pack, and which ones are installed
   0to1 packs info <id>       # what it gives, source, licence, size
   0to1 packs add <id>
   0to1 packs remove <id>
   0to1 packs update
   ```

Things to know:

- A pack is other people's text that your agents follow, with your permissions. Read a pack
  before you add it.
- Mission Control never runs a script from a pack during the install. A pack never replaces a
  skill or agent of your own with the same name.
- A pack is not in private mode unless you turn it on: `0to1 packs private <id> on`.
- Running agents keep the old set. New agents get the new packs.

**Cost.** Free (open source). Some packs work better with API keys of their own.
**Skip.** Press `s`. Agents still have the skills that ship with Mission Control.
**Finish later.** `0to1 connect packs`, or `0to1 packs add <id>`.
**Check.** `0to1 packs list`.

The list of packs with sources and licences, your own packs, and `MC_PACKS` for `--yes`:
[SKILL-PACKS.md](SKILL-PACKS.md).

## Step 9: Private and cheap models (optional)

**What you get.** Chats on private models through your own key. A private chat does not use
your Claude account. It has its own config folder, its own memory and no telemetry, and an
egress guard blocks the Anthropic hosts. Private chats can read the shared memory of your normal
chats, but they never write to it (setting `private.readNormalMemory`). These models are also cheaper per token. Read the
limits first: [SECURITY.md](SECURITY.md#private-mode).

The default provider is Venice. You can add two kinds of Venice keys. Mission Control spends
**daily keys first** and the **paid key last**. When a key is empty or expired, the next key
takes over, so a chat does not break.

```
request ──► daily key 1 ──► daily key 2 ──► … ──► paid key (does not expire)
```

### Option A: a paid Venice key (the fallback that does not expire)

1. Open https://venice.ai/settings/api and sign in.
2. Add credit and make an API key. Venice's pricing page says USD credits bought by card or
   crypto do not expire.
3. Run `0to1 connect venice`. When it asks for the paid key, paste it at the hidden prompt.

### Option B: daily keys from CheapTokens

[CheapTokens](https://cheaptokens.ai) is a separate business that resells same-day Venice API
keys at a discount. It is independent of Venice. This is one option, not a recommendation.
Facts from its site, checked on 2026-12-07:

| Fact | Detail |
|---|---|
| What you buy | A Venice API key with same-day credit |
| When it stops | At 00:00 UTC. Unused balance goes to zero |
| Discount | It grows through the UTC day, up to "90% off from 23:00 UTC" |
| Limits | No subscription. No refunds. A day's credits can sell out |
| Where | https://cheaptokens.ai/buy, by card or USDC |
| Recurring credits | The Reserve page: https://cheaptokens.ai/reserve |

Because unused balance is lost at midnight UTC, buy only what you will use that day.

1. Buy a key at https://cheaptokens.ai/buy.
2. Run `0to1 connect cheaptokens` (the same command as `0to1 connect venice`).
3. When it asks for a daily key, paste it at the hidden prompt.
4. Tomorrow, add the next key the same way. Expired keys leave the chain by themselves.

**Add a paid Venice key as well (option A).** Then a chat keeps working when the daily key runs
out or expires in the middle of your work.

### Option C: your own endpoint

Any OpenAI-compatible endpoint works, for example a model you host.

```bash
0to1 config set private.provider openai-compatible
0to1 config set private.endpoint http://127.0.0.1:8000/v1
0to1 config set private.defaultModel <model id at your endpoint>
0to1 private up
```

### After the key

Setup starts the private proxy on this machine. It needs Docker or `uv`.

**Cost.** You pay the key provider for what you use. The model list with prices per million
tokens: `0to1 private models`.
**Skip.** Press `s`. The model menu still lists the private models, but they do not answer until
you add a key.
**Finish later.** `0to1 connect venice`.
**Check.**

```bash
0to1 keys list        # the key chain, no values
0to1 keys balance     # balance per key
0to1 private status   # the proxy
```

Then pick a **Private:** entry in the model menu of a new chat. See which hosts a private chat
contacted with `0to1 private egress`. With the ops module on, you get an alert before a daily
key expires and when a balance is low.

## Step 10: Telegram (optional)

**What you get.** Run and watch agents from your phone. Each session gets its own topic in a
Telegram group. You get live progress, approve and reject buttons, and ops alerts.

You need three values: a bot token, your user ID, and a group ID.

1. **Make the bot.** Open [@BotFather](https://t.me/BotFather) in Telegram. Send `/newbot`.
   Give the bot a name. Give it a username that ends in `bot`. BotFather replies with a token.
2. **Find your user ID.** Send any message to [@userinfobot](https://t.me/userinfobot). It
   replies with a number. (This bot is run by a third party. Any bot that shows your ID works.)
3. **Make a group.** In the group settings, turn on **Topics**. This makes it a forum group.
4. **Add your bot to the group.** Make it an admin with the **Manage Topics** right.
5. **Find the group ID.** Forward a message from the group to @userinfobot. The ID of a forum
   group starts with `-100`. Another way: open the group in web.telegram.org. The number in the
   address, with `-100` in front, is the ID.
6. **Give the values to Mission Control.** In setup, press Enter on this step. Or later:
   ```bash
   0to1 connect telegram
   ```
   Paste the token at the hidden prompt. Type your user ID and the group ID.
7. **Test.** Setup sends a test message. Open your bot in Telegram and press **Start** once, so
   it can also message you directly.

Rules to know:

- **One bot, one reader.** Telegram lets only one program read a bot's messages. Do not use the
  same bot token in another program or a second install. Make a second bot for that.
- **Only you.** The bot answers only your user ID. Keep the group private.
- **No secrets in topics.** Session text goes through Telegram's servers.
- The bot never replies in your personal chats. It works only in its own group and its own DM.

**Cost.** Free. About 5 minutes in the Telegram app.
**Skip.** Press `s`. **Finish later.** `0to1 connect telegram`.
**Check.** `0to1 status` shows the Telegram service running. `0to1 ops test-alert` sends a test
message. Send `/whoami` in the group. Commands and roles: [the Telegram module](../modules/telegram/README.md).

## Step 11: Laptop bridge and the handoff folder (optional)

This step is for a **server** install. On a laptop install, setup marks it "not needed": your
handoffs are already on your machine.

**What you get.** A server has no screen. The bridge connects it to your laptop:

- handoff notes appear in a folder on your laptop, `~/Desktop/0to1`;
- an agent can open a browser window on your laptop, so you sign in to a site yourself;
- the design crew copies design bundles to the laptop.

### What a handoff is

When an agent needs you (a login, `sudo`, a CAPTCHA, a payment), it writes a short text file
with the exact steps and waits. A handoff file looks like this:

```
WHAT: Log in to Vercel on the server
WHY: The deploy needs an account session
FROM: chat:abc123

1. Open a terminal on the server and start the login.
[server] vercel login
2. Open the link that the command prints. Approve the login.
```

Each command is on its own line, so a triple-click copies it. The tag says where to run it:
`[laptop]`, `[server]` or `[browser]`. A handoff never holds a key or a password. It holds the
command that asks you for it.

Where you see handoffs:

| Place | How |
|---|---|
| Dashboard | **Settings → Handoffs: waiting for you** ([tour](DASHBOARD.md#handoffs-card)) |
| Terminal | `0to1 handoff list`, `0to1 handoff show <file>`, `0to1 handoff done <file>` |
| Laptop folder | `~/Desktop/0to1` (with the bridge). Move a file into its `done` folder to mark it done |
| Telegram | A critical ops problem sends an alert that names the handoff file |

### Connect the laptop

You need SSH from the server to the laptop. A private network makes that easy and safe.
Tailscale is the tested way; its personal plan is free.

1. Put both machines on Tailscale, with the same account. On the laptop, install it from
   https://tailscale.com/download and sign in. On the server, `0to1 connect laptop` asks
   "Set up Tailscale first?" when Tailscale does not run there. Say yes: it installs and
   connects Tailscale with your consent, as in [step 12](#step-12-remote-access-tailscale-optional).
2. On a Mac laptop, turn on **System Settings → General → Sharing → Remote Login**.
3. On the server, make an SSH key if you have none: `ssh-keygen -t ed25519`.
4. Copy the public key to the laptop: `ssh-copy-id <laptop-user>@<laptop-name>`.
5. In setup, press Enter on this step. Or later: `0to1 connect laptop`. With Tailscale up, it
   lists your devices by name, and you pick the laptop. Then type your user name there and the
   folder (default `~/Desktop/0to1`).
6. Setup tests the connection and starts the sync.

Did you install with `0to1 deploy`? It offers this pairing at the end, when Tailscale runs on
the laptop. It asks first. See [DEPLOY.md](DEPLOY.md#the-laptop-bridge).

Open handoffs are copied to the laptop every 3 minutes. When the laptop sleeps, the notes wait
on the server and the sync catches up later. The sync never deletes a file on the laptop.

**Cost.** Free.
**Skip.** Press `s`. You still read handoffs in the dashboard and with `0to1 handoff list`.
**Finish later.** `0to1 connect laptop`.
**Check.** `0to1 bridge status` (laptop online, last sync). `0to1 ops test-alert --handoff`
writes a test handoff; it appears in `~/Desktop/0to1` within a few minutes.

Security: the server holds an SSH key that can log in to your laptop. Protect the server first.
Details: [SECURITY.md](SECURITY.md#the-laptop-bridge) and [the bridge module](../modules/bridge/README.md).

## Step 12: Remote access (Tailscale) (optional)

This step is for a **server** install. On a laptop install, setup marks it "not needed".

**What you get.** You open the dashboard from your laptop or phone over a private network, with
HTTPS. Only your own devices can reach it. The port is never public.

**Why it matters.** The dashboard has no login, and it can start shells. **Never open its port
to the internet.** Do not add a firewall rule for it. Do not put it behind a public reverse proxy.

**What to do**

1. In setup, press Enter on this step. Or later, on the server:
   ```bash
   0to1 connect tailscale
   ```
2. Answer `tailscale` or `ssh-tunnel`.
3. With `tailscale`, the command checks what is there and does only what is missing. It shows
   each command and asks before it runs it. The default answer is no.

   | Part | Command it runs after your "y" | Note |
   |---|---|---|
   | Install | `curl -fsSL https://tailscale.com/install.sh \| sh` | The official installer. It asks for your sudo password |
   | Connect | `sudo tailscale up` | It prints a login link. Open the link and sign in |
   | Share the dashboard | `sudo tailscale serve --bg 7777` | It uses your port, if you changed it. The first time, Tailscale can print a link that turns on HTTPS for your network |

4. The command prints the address, like `https://<server>.<your-tailnet>.ts.net`, and saves it.
   Read it again with `0to1 config get remote.url`.
5. Install Tailscale on your laptop and phone: https://tailscale.com/download. Sign in with the
   same account. Open the address.

Things to know:

- **You said no to a part?** The command prints the commands that are left. Run them yourself,
  then run `0to1 connect tailscale` again. The step stays open until then.
- **No terminal?** When an agent or a script runs the command, it installs nothing and runs no
  `sudo`. It writes the commands into a handoff note (`0to1 handoff list`), and the step stays open.
- **Never Funnel.** Mission Control never runs `tailscale funnel`. Funnel puts the page on the
  public internet. `0to1 doctor` fails when Funnel is on. Turn it off: `sudo tailscale funnel reset`.
- See what is shared: `tailscale serve status`. Stop sharing: `sudo tailscale serve reset`.
- Every device and user in your Tailscale network can open the dashboard. If you share the
  network with other people, limit the server with Tailscale access rules.

### SSH tunnel (no Tailscale)

1. Run `0to1 connect tailscale` and answer `ssh-tunnel`. The command installs nothing. It records your choice,
   so setup shows the step as done.
2. On your laptop, run:
   ```bash
   ssh -N -L 7777:127.0.0.1:7777 <user>@<server>
   ```
3. Open `http://127.0.0.1:7777`. The tunnel is open while the command runs.

**Cost.** Free (the Tailscale personal plan). The install needs `sudo` once.
**Skip.** Press `s`. The dashboard stays reachable on the server itself, and through an SSH tunnel.
**Finish later.** `0to1 connect tailscale`.
**Check.** `0to1 doctor` shows the rows `remote: dashboard address`, `remote: tailscale` and
`remote: serve` (with the bridge module on). `0to1 config get remote.mode` shows your choice.

Choosing a server, `0to1 deploy`, and the full remote-access page: [DEPLOY.md](DEPLOY.md).

## Step 13: More models (optional)

**What you get.** More entries in the model menu, picked per chat or task.

### OpenRouter

Many models through one key.

1. Open https://openrouter.ai/keys and sign in.
2. Make a key. Set a spend limit on it.
3. Run `0to1 connect openrouter`. Paste the key at the hidden prompt.

After that, `--model openrouter:<model id>` works, and the model menu lists the aliases you add
with `0to1 providers add`. Details: [the router module](../modules/router/README.md).

**Cost.** You pay OpenRouter per token. Prices differ per model.

### Cursor

A second model family for reviews. The `dispatch-cursor` skill asks a Cursor agent for a second
opinion on a branch. You need the `cursor-agent` program and a Cursor account.

1. Open https://cursor.com/dashboard and make an API key.
2. Run `0to1 connect cursor`. Paste the key at the hidden prompt.

**Cost.** Your Cursor plan.

**Skip.** Press `s`. The review pipeline works without Cursor.
**Finish later.** `0to1 connect openrouter` / `0to1 connect cursor`.
**Check.** `0to1 models` lists every model the menu shows. `0to1 providers list`.

## Step 14: Start on boot (optional)

**What you get.** Mission Control starts when the machine boots, and starts again if it stops.

1. In setup, press Enter on this step. Or later: `0to1 connect autostart`.
2. On Linux it writes systemd user units. On macOS it writes launchd agents. If your system
   cannot use user units, the command writes the unit files and prints the `sudo` commands for
   you to run.

**Cost.** Free. **Skip.** Press `s`. Start by hand with `0to1 start`.
**Finish later.** `0to1 connect autostart`.
**Check.** `0to1 service status`. Reboot once and run `0to1 status`.

Note: with the `uv` runner, the private proxy does not start again after a reboot. Run `0to1 private up`.

## Step 15: Finish

**What it does.** It runs the health check, prints the checklist and the dashboard address, and
suggests a first chat and a first task.

1. Read the health check. Each problem has one line that fixes it.
2. Read the checklist. Each open step shows the command that finishes it.
3. Open the dashboard: `0to1 open`.

**Check at any time.**

```bash
0to1 setup --status   # the checklist
0to1 doctor           # health of every part
0to1 status           # what is running
```

---

## Open the dashboard from another device

The dashboard has no login, and it can start shells. **Never open its port to the internet.**
Use a private network. There are two safe ways:

| Way | How |
|---|---|
| Tailscale Serve (laptop and phone) | On the server: `0to1 connect tailscale`. Steps: [step 12](#step-12-remote-access-tailscale-optional) |
| SSH tunnel (no Tailscale) | On your laptop: `ssh -N -L 7777:127.0.0.1:7777 <user>@<server>`, then open `http://127.0.0.1:7777`. `0to1 open` on the server prints this command with your port |

Do **not** use `tailscale funnel`. Funnel publishes the page to the whole internet.
The full page: [DEPLOY.md](DEPLOY.md#open-the-dashboard-from-your-laptop-or-phone).

---

## The video crew (optional)

Ten agents that make short brand videos. The crew is off by default, and it is not one of the
15 steps. Turn it on with:

```bash
0to1 connect video
```

It downloads the crew into `~/.0to1/crews/video`. Its own installer downloads about 1.5 GB of
tools; setup asks before it runs that.

| Key | Needed | What for | Where |
|---|---|---|---|
| `VENICE_API_KEY` | yes | Image, video, voice, music | https://venice.ai/settings/api (the paid key of step 9) |
| `PEXELS_API_KEY` | no | Free stock footage | https://www.pexels.com/api/ |
| `PIXABAY_API_KEY` | no | Free stock footage | https://pixabay.com/api/docs/ |
| `GETXAPI_KEY` | no | Paid fallback for post metrics on X | https://getxapi.com |

Set an optional key with `0to1 secret set PEXELS_API_KEY tools` (hidden prompt).

**Cost.** Paid generation costs money. Typical: $0 for a motion-only post, $2–5 for a 15-second
post with AI shots, $20–25 for a launch film. Details: [the video module](../modules/crews-video/README.md).

---

## First chat, first task, first schedule

### First chat

1. Open the dashboard: `0to1 open`.
2. On **Home**, leave "Add repo or folder" empty. Type a question in the box, for example
   "What can you do on this machine? List your tools."
3. Pick a model if you want one. Click **Start task**. With no repo, this starts a chat.

A chat is one agent with no code branch. Use it for questions, research and plans.

### First task

A task is coding work. It gets its own git worktree and branch, so it cannot break your
working copy.

1. On **Home**, click **+ Add repo or folder** and pick a git repository.
2. Write the goal in plain words: "Add GET /health that returns 200 and the version. Add a test."
3. Click **Start task**. Or use the command line:
   ```bash
   0to1 task create --title "Add a health endpoint" \
     --description "GET /health returns 200 and the version" \
     --repo-path "$HOME/projects/my-app"
   ```
4. Watch the agent in the task's terminal. Or open it in your own terminal: `0to1 attach`.
5. Read the report. It starts with the result. Then it has a table: item, status, evidence.
   "Not verified" means the agent could not run that check.
6. Open **Diff**, review the change, and merge the branch when you are satisfied.

For larger work, ask the planner first: start a chat with the role **planner** and say "Plan
this ticket: …". It writes a goal brief with acceptance criteria. Before you merge, start a
chat with the role **reviewer** on the branch. The four core roles:
[DASHBOARD.md](DASHBOARD.md#run-as-agent-the-core-roles).

### First schedule

1. Open **Schedules** (under **More**) and click **New schedule**.
2. Pick a template, for example **Custom Prompt**. Write what the agent does in each run.
3. Pick the repository and the time. Save it.
4. Open the row and click **Run now** to see one result.

Start with one schedule. Each run uses your Claude plan.

The tour of every dashboard area: [DASHBOARD.md](DASHBOARD.md).

---

## Everyday commands

| Command | What it does |
|---|---|
| `0to1 status` | Show what is running |
| `0to1 open` | Print the dashboard address; on a laptop, open it |
| `0to1 setup --status` | The setup checklist |
| `0to1 connect` | Integrations and their status |
| `0to1 doctor` | Check every part and print fixes |
| `0to1 handoff list` | Notes that wait for you |
| `0to1 import --list` | What Mission Control sees of your Claude Code setup |
| `0to1 packs list` | Skill packs, and which ones are installed |
| `0to1 logs -f` | Follow the log |
| `0to1 restart` | Stop, then start |
| `0to1 backup` | Save settings, chats, memory and notes to one file |
| `0to1 update` | Get the newest version. Your settings and secrets stay |
| `0to1 uninstall` | Remove links and services. Your data stays unless you add `--purge` |

---

## Link check

External links in this guide, checked on 2026-12-07. "Not verified" means an automated check
could not confirm the page; open it in a browser.

| Link | Result |
|---|---|
| https://0to1.space/install.sh | **Not verified.** The address answered "not found" on the check date. Until it is published, use the git clone path |
| https://github.com/Ash-code183/0to1-mission-control | **Not verified.** Not public on the check date |
| https://claude.ai/install.sh | Verified: answers and redirects to the Claude Code install script |
| https://code.claude.com/docs/en/authentication | Verified: `claude setup-token`, one-year token, `CLAUDE_CODE_OAUTH_TOKEN`, the plans |
| https://app.tavily.com | Verified. Free plan of 1,000 credits a month: verified on docs.tavily.com |
| https://dashboard.exa.ai/api-keys | **Not verified** (the page refused the automated check). Free credits: verified on https://exa.ai/pricing |
| https://github.com/h4ckf0r0day/obscura | Verified: the project and its v0.2.8 release exist; licence Apache-2.0. Its speed numbers, tool count and glibc need are the project's and the installer's statements: **not verified** here |
| https://venice.ai/settings/api | Verified: the page answers (it needs a sign-in). Credits that do not expire: verified on docs.venice.ai/pricing |
| https://cheaptokens.ai, `/buy`, `/reserve` | Verified: every fact in the table of step 9 |
| https://t.me/BotFather, https://t.me/userinfobot | Verified: both pages answer. The `/newbot` steps: verified on core.telegram.org/bots/features |
| Group ID starts with `-100`; the **Manage Topics** right | **Not verified** against Telegram's documentation. Taken from the Telegram module, which is tested with these values |
| https://tailscale.com/download, https://tailscale.com/install.sh | Verified |
| `tailscale serve --bg`, `serve status`, `serve reset`, Funnel is public | Verified on tailscale.com/docs (Serve and its command reference) |
| `sudo tailscale up`, `tailscale funnel reset`, the HTTPS link on the first `serve` | **Not verified** for this guide. The code of `0to1 connect tailscale` records its own check against the Tailscale docs on 2026-12-07 |
| Skill pack sources and licences | Not checked for this guide. [SKILL-PACKS.md](SKILL-PACKS.md) records its own check |
| https://openrouter.ai/keys | Verified: redirects to the OpenRouter sign-in, then to the keys page |
| https://cursor.com/dashboard | **Not verified** (redirects to the Cursor sign-in and refuses automated checks) |
| https://www.pexels.com/api/ | **Not verified** (the page refused the automated check) |
| https://pixabay.com/api/docs/, https://getxapi.com | Verified: the pages answer |
| https://deb.nodesource.com/setup_22.x | Verified: the script answers |
