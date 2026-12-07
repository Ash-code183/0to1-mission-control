# Security

One page. Read it before you run Mission Control on a server.

## The main fact

**The dashboard can start shells on your machine, and it has no login.** Anyone who can reach
its port can run commands as your user. Every default exists because of this fact.

## What we protect, and from whom

| Asset | Threat | Default that protects it |
|---|---|---|
| A shell on your machine | Someone on the network opens the dashboard | Listens on `127.0.0.1` only. `0to1 doctor` warns on `0.0.0.0`. Setup warns and asks before it keeps `0.0.0.0` |
| Your API keys | An agent, a log or a backup leaks a key | Files are mode 0600 in a 0700 folder. Three scopes. Values are never printed. Backups leave secrets out |
| Your Claude account | A private chat sends data to it by mistake | Private mode has its own config folder and an egress guard |
| Your accounts on other sites | An agent types a password or spends money | Agents never type passwords. They write a handoff note and wait. They ask before a deploy, a post, a send or a payment |
| Your `~/.claude` setup | Setup overwrites your own files | Setup adds one marked block and links named `0to1-*`. Uninstall removes only those |

## Network

- Keep `server.bind` at `127.0.0.1`.
- For remote access use **Tailscale Serve** (`sudo tailscale serve --bg 7777`) or an SSH tunnel.
  Both keep the dashboard inside your private network. `0to1 connect tailscale` sets up Serve.
  It runs the installer and each `sudo` command only after your yes in a terminal. Without a
  terminal it runs nothing and writes a handoff note.
  Steps: [ONBOARDING.md](ONBOARDING.md#step-12-remote-access-tailscale-optional) and [DEPLOY.md](DEPLOY.md).
- Never use `tailscale funnel`, a public reverse proxy, or an open firewall port. Mission
  Control never turns Funnel on. On a server with the bridge module on, `0to1 doctor` fails
  when Funnel is on.
- `0to1 deploy` sends no key and no token to the server. You type them there, hidden.
- On Tailscale, every device and user in your network can open the dashboard. If you share your
  network with other people, limit the server with Tailscale access rules.
- The browser debugging port that agents use (CDP) is bound to `127.0.0.1` on both machines.
  Agents close it after use. A CDP port left open is an open door to that browser profile.

## Secrets

- **Keys enter at a hidden prompt only:** `0to1 setup`, `0to1 connect <service>` or `0to1 secret set`. No command takes a secret as an argument. Without a terminal, a command reads a secret from its environment variable; set that from a secret manager, not by typing it on a command line.
- **An AI agent that sets up Mission Control never handles a key.** It gives you the command (in Claude Code: `! 0to1 connect tavily`) or writes a handoff with the command. The reports for agents (`0to1 setup --plan --json`, `--status --json`) hold names and true/false, never values. Rules: [AGENTS.md](../AGENTS.md).
- Location: `~/.0to1/secrets/{core,models,tools}.env`.
- `core` reaches the dashboard and every agent. `models` reaches only the model shims.
  `tools` reaches only a program started with `0to1 with-tools`.
- **Limit:** agents run as your user. A scope keeps a key out of an agent's environment. It
  does not stop an agent that decides to read the file. Do not store a key you cannot afford to
  lose. Use provider-side spend limits.
- A `core` key is visible to every agent, every MCP server and every tool that an agent starts.
- Rotate a key when a machine is lost or a log shows it: `0to1 secret set NAME <scope>`.

## Agents

- Agents run with your user's rights, in git worktrees. A worktree protects your working copy
  from edits. It is not a sandbox.
- Prompt injection is real. A web page, an issue or a file can contain text that tells an agent
  to do something. Review diffs before you merge. Give agents only the repos and keys they need.
- Run a server install under its own user account, without `sudo` rights where you can.
- **Per-action approval.** Setup asks once: "Let agents work without asking for each action?"
  Agents run in background terminals, so they cannot stop for an "Allow" click on every file edit
  or command. **Yes** (the default) starts Claude agents in skip-permissions mode: they edit files
  and run commands as your user, inside their task folder, without asking. **No** keeps Claude's
  approval prompts: each agent waits on every tool use until you approve it in its dashboard
  terminal. Change it later: `0to1 config set agents.autonomous false`, then `0to1 setup`.
- **Skill packs and imported agents are third-party instructions.** Agents follow them with your
  rights. Mission Control installs a pack from its official source, compares a git pack with its
  pinned commit, and runs no script from it during the install. It does not check a repository
  that you add yourself. Read a pack before you add it ([SKILL-PACKS.md](SKILL-PACKS.md)).
- For sessions the dashboard starts, and only those, Mission Control answers Claude's first-run
  questions up front: the first-run wizard, "Do you trust this folder?" (for that session's folder
  only) and the one-time skip-permissions warning. Sessions you start yourself are not touched.

## Web tools

- A search tool sends each query to its service (Tavily, Exa). Do not let agents search for secrets.
- **Obscura** (optional, `0to1 connect obscura`) is a third-party program. Setup downloads a pinned release and checks it against the release's SHA256SUMS file, or uses the official Docker image pinned by digest. It is not part of this repository; read its licence and code before you rely on it.
- Obscura's stealth mode is only for public pages that block headless browsers. Agents never use it to get past a login, a paywall, a CAPTCHA, a rate limit or a site's terms. This is a rule in the agent instructions, not a technical lock.
- For a login or a CAPTCHA, agents use the headed browser on your laptop and you type. Agents never type passwords.

## Private mode

What it guarantees:
- A private chat does not use your Claude login. It has its own config folder with no
  credentials.
- It loads no founder harness and none of your normal hooks. It sends no telemetry.
- Private chats share one private memory. They can read the shared memory of your normal chats,
  but a guard blocks every write to it. Turn the read off: `0to1 config set private.readNormalMemory false`.
- An **egress guard** blocks the Anthropic and Claude hosts and common telemetry hosts.
  It logs every host the chat contacts. Read the log: `0to1 private egress`.

What it does not guarantee:
- **The model provider sees your prompts.** "Private" means private from your Claude account,
  not from the provider. Read the provider's data policy. For full control, use your own endpoint.
- **MCP servers that you add can still reach the internet.** A search tool sends your query to
  its service.
- **A tool you let into private mode can see the private chat.** This covers the skills and MCP
  servers of `0to1 import --private` and the packs of `0to1 packs private <id> on`. An MCP server
  can send what it sees to its own service. Pick only tools you trust.
- Tools that an agent runs (curl, git, package managers) follow the same guard only when they
  use the proxy settings of the session. Treat a private chat as private talk, not as an
  air-gapped machine.
- Do not run a private chat from inside a normal chat or task. The dashboard may summarize what
  it sees with a normal model. Start private chats from the model menu or with `0to1 private`.
- Agents do not move work to a private model to get around a refusal. This is a rule in the
  playbook, not a technical lock.

## Telegram

- Only `telegram.ownerId` can give commands. Keep the group private.
- The bot token is a `tools` secret. One token, one reader.
- Session text goes through Telegram's servers. Do not send secrets in a topic.

## The laptop bridge

- The server holds an SSH key that can log in to your laptop. Anyone who takes over the server
  can reach the laptop. Protect the server first.
- The pairing at the end of `0to1 deploy` adds the server's public key to `~/.ssh/authorized_keys`
  on the laptop. It asks first. To undo it, remove that line.
- Handoff notes never contain secret values. They contain the command that sets the secret.

## What never ships

- **No automatic replies on your personal messengers.** No agent answers people as you.
- **No trade execution.** No skill buys, sells or swaps assets.
- No hosted relay. No analytics. No account with us.
- No personal data of the authors: `scripts/scrub-check.sh` checks every commit.

## Report a problem

Open a private security advisory on the GitHub repository. Do not open a public issue for a
vulnerability.
