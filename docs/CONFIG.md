# Configuration

Mission Control keeps two kinds of data apart:

- **Settings** are not secret. File: `~/.0to1/config.json`. Command: `0to1 config`.
- **Secrets** are keys and tokens. Files: `~/.0to1/secrets/*.env` (mode 0600). Command: `0to1 secret`.

```bash
0to1 config list                 # every setting
0to1 config get server.port
0to1 config set server.port 7788
0to1 secret set TAVILY_API_KEY tools     # hidden prompt
0to1 secret list                 # names only, never values
0to1 secret check                # which keys the enabled modules still need
```

Most people never edit these by hand. The guided setup and `0to1 connect <service>` write them:

```bash
0to1 setup --status              # which setup steps are done, skipped or open
0to1 connect                     # every integration with its status
0to1 connect tavily              # set up one integration (hidden prompt for the key)
0to1 connect tavily --skip       # record it as skipped
0to1 import                      # your Claude Code setup: writes private.imported* and roles.userAgents
0to1 packs add <id>              # a skill pack: writes packs.enabled
0to1 connect tailscale           # remote access: writes remote.mode and remote.url
```

Restart after you change a setting: `0to1 restart`. Run `0to1 playbook render` after you change
an `owner.*` or `laptop.*` setting, so the agent rules get the new values.

## Settings

<!-- Add a row per key. Keep the table sorted by section, in the order of DEFAULTS in cli/lib/config.mjs. -->

| Key | Default | Module | Meaning |
|---|---|---|---|
| `version` | `1` | core | Format version of the settings file. Do not change it. |
| `owner.name` | (empty) | playbook | Your name. Agents use it in reports and rules. |
| `owner.timezone` | (empty) | playbook, ops | Your time zone, for example `Europe/Berlin`. Used for schedules and report times. |
| `server.bind` | `127.0.0.1` | core | Address the dashboard listens on. Keep `127.0.0.1`. `0.0.0.0` opens it to every network; the dashboard has no login. |
| `server.port` | `7777` | core | Port of the dashboard. |
| `modules.enabled` | `[]` | core | List of module ids that are on. Setup fills it. Required modules are always on. |
| `agents.autonomous` | (asked in setup; default yes) | core | `true` = agents act without approval for each action. `false` = each agent waits for your approval. Run `0to1 setup` after a change. Env for `--yes`: `MC_AUTONOMOUS`. |
| `laptop.host` | (empty) | bridge, playbook, crews-design | Name of your laptop on the private network. Empty = no laptop. |
| `laptop.user` | (empty) | bridge, playbook, crews-design | Your user name on the laptop. |
| `laptop.handoffDir` | `~/Desktop/0to1` | bridge, crews-design | Folder on the laptop for handoff notes and design bundles. |
| `telegram.groupId` | (empty) | telegram, ops | ID of your Telegram group with Topics. It starts with `-100`. |
| `telegram.ownerId` | (empty) | telegram, ops | Your Telegram user ID. Only this user can give commands. |
| `private.provider` | `venice` | private | Provider for private mode: `venice` or `openai-compatible`. |
| `private.endpoint` | (empty) | private | URL of your own endpoint, when the provider is `openai-compatible`. |
| `private.defaultModel` | (empty) | private | Model for `0to1 private` with no model name. Empty = the provider's default. |
| `private.readNormalMemory` | `true` | private | `true` = private chats can read the shared memory of your normal chats. They never write to it. `false` = they see their own memory only. |
| `private.importedSkills` | `[]` | private, import | Names of your own skills that private chats may use. Set it with `0to1 import --private`. |
| `private.importedMcp` | `[]` | private, import | Names of your own MCP servers that private chats may use. Names only; a key stays in the secret store. Set it with `0to1 import --private`. |
| `private.packs` | `[]` | private, packs | Ids of git skill packs that private chats may use. Set it with `0to1 packs private <id> on` or `off`. |
| `packs.enabled` | `[]` | packs | Ids of the installed skill packs. `0to1 packs add`, `remove` and `update` write it. Do not edit it by hand. |
| `roles.userAgents` | `[]` | roles, import | Names of your agents in `~/.claude/agents` that show in the dashboard's role menu. Set it with `0to1 import --roles`, then `0to1 restart`. |
| `remote.mode` | (not set) | bridge | How you reach a server's dashboard from other devices: `tailscale-serve` or `ssh-tunnel`. `0to1 connect tailscale` writes it. |
| `remote.url` | (not set) | bridge | The dashboard address on your Tailscale network (`https://<machine>.<your-tailnet>.ts.net`). `0to1 connect tailscale` writes it. |
| `deploy.host` | (not set) | core | On the laptop: the server (`user@host`) that `0to1 deploy` installed, when you chose to save it. |
| `memory.shared` | `true` | memory | `true` = all chats share one memory. `false` = each chat keeps its own. |
| `memory.roster` | `10` | memory | How many recent chats a new chat is told about. |
| `memory.summarize` | `haiku` | memory | Model that writes the chat summaries. |
| `ops.diskAlertPct` | `85` | ops | Alert when the disk is fuller than this percentage. |
| `ops.keyExpiryAlertHours` | `3` | ops | Alert when a daily key expires in fewer hours than this. |
| `ops.keyLowBalancePct` | `20` | ops | Alert when a key's balance is under this percentage. |
| `ops.healthIntervalSec` | `300` | ops | Seconds between two health checks. |

## Secrets

Each secret lives in exactly one scope. The scope decides which processes can read it.

| Scope | File | Who can read it |
|---|---|---|
| `core` | `secrets/core.env` | The dashboard and every agent it starts |
| `models` | `secrets/models.env` | The model shims only (they call the provider for an agent) |
| `tools` | `secrets/tools.env` | Only a program started with `0to1 with-tools <command>` (MCP servers, the Telegram client, media tools) |

Put a key in the narrowest scope that works. A `core` key is visible to every agent.

<!-- Add a row per secret. Columns: name, scope, module(s), needed?, what it is for, where to get it. -->

| Secret | Scope | Module | Needed | What it is for | Where to get it |
|---|---|---|---|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | core | core | On a server. A laptop can use your normal Claude Code login | Lets agents use your Claude plan without a browser | Run `claude setup-token` |
| `CURSOR_API_KEY` | core | crews-ops | Optional | Second-model review with Cursor (`dispatch-cursor`) | https://cursor.com/dashboard |
| `VENICE_API_KEY` | models | private, crews-video | To use private mode with Venice; required for the video crew | Private models; image, video, voice and music generation | https://venice.ai/settings/api |
| `OPENROUTER_API_KEY` | models | router | Optional | Example of a provider key. Each provider you add with `0to1 providers add` names its own key (`--key-name`) | https://openrouter.ai/keys |
| `TAVILY_API_KEY` | tools | tools | Optional | Web search for agents | https://app.tavily.com |
| `EXA_API_KEY` | tools | tools | Optional | Semantic web search for agents | https://dashboard.exa.ai/api-keys |
| `TELEGRAM_BOT_TOKEN` | tools | telegram, ops | Required for Telegram | The bot that carries your sessions and alerts | https://t.me/BotFather (`/newbot`) |
| `PEXELS_API_KEY` | tools | crews-video | Optional | Free stock footage | https://www.pexels.com/api/ |
| `PIXABAY_API_KEY` | tools | crews-video | Optional | Free stock footage | https://pixabay.com/api/docs/ |
| `GETXAPI_KEY` | tools | crews-video | Optional | Paid fallback for post metrics on X | https://getxapi.com |

The easy way to add any of these: `0to1 connect <service>` ([ONBOARDING.md](ONBOARDING.md)). `0to1 secret set NAME <scope>` does the same for one name. Both ask at a hidden prompt.

Private-mode key pool: add keys with `0to1 connect venice`, or `0to1 keys add` (a daily key: `--daily`). The pool spends
daily keys first and the paid key last. See `0to1 keys list`.

Rules:
- Never paste a key into a chat, a file, a commit or a handoff note. Never put one on a command line.
- An AI agent that sets up Mission Control never sees a key: it gives you the command, and you type the key ([AGENTS.md](../AGENTS.md)).
- A normal backup (`0to1 backup`) leaves the secrets out. `--include-secrets` puts them in;
  keep that file private.
- To rotate a key, run `0to1 connect <service>` (or `0to1 secret set NAME <scope>`) again, then `0to1 restart`.

## Environment variables

These change where things live or how setup runs. Most people need none of them.

<!-- Add a row per variable. -->

| Variable | Default | Meaning |
|---|---|---|
| `MC_HOME` | `~/.0to1` | Home folder of the install: settings, secrets, data |
| `MC_APP_DIR` | `$MC_HOME/app` | Where the installer puts the app |
| `MC_BIN_DIR` | `~/.local/bin` | Where the installer puts the `0to1` command |
| `MC_NONINTERACTIVE` | (unset) | `1` = ask nothing; use defaults and environment values (same as `--yes`) |
| `MC_MODULES` | (unset) | Modules to turn on: a comma list of ids, `all` or `default` |
| `MC_OWNER_NAME`, `MC_TIMEZONE` | (unset) | Values for `owner.name` and `owner.timezone` |
| `MC_BIND`, `MC_PORT` | (unset) | Values for `server.bind` and `server.port` |
| `MC_MACHINE` | detected | `server` or `laptop` |
| `MC_CFG_<KEY>` | (unset) | Any module setting: upper case, dots as underscores (`telegram.ownerId` → `MC_CFG_TELEGRAM_OWNERID`) |
| `MC_LINK_CLAUDE` | link | `0` = do not link agents, skills and rules into `~/.claude` |
| `MC_AUTONOMOUS` | `1` | Value for `agents.autonomous` in `0to1 setup --yes`. `0` = agents wait for your approval on each action |
| `MC_INSTALL_SERVICE` | no | `1` = install the boot service |
| `MC_IMPORT` | (unset) | Setup step 6 without questions (`0to1 setup --yes`, `0to1 connect import --from-env`). `local` = fold the project memories of this machine into shared memory. `laptop` = also copy skills, agents, rules, `CLAUDE.md` and memory files from the laptop; nothing is replaced. Unset = the step is skipped. See [IMPORT.md](IMPORT.md#setup-without-questions) |
| `MC_PACKS` | (unset) | Setup step 8 without questions (`0to1 setup --yes`, `0to1 connect packs --from-env`). A comma list of pack ids, `recommended`, or `none`. One unknown id = nothing is installed. Unset = the step is skipped. See [SKILL-PACKS.md](SKILL-PACKS.md#commands) |
| `MC_OBSCURA` | (unset) | `1` = install the Obscura browser in `0to1 setup --yes` or `0to1 connect obscura --from-env` |
| `MC_REGISTER_MCP` | register | `0` = the tools module does not register MCP servers with Claude Code |
| `MC_NEW_KEY` | (unset) | A daily private-model key for `0to1 connect venice --from-env` and `0to1 keys add --daily`. Set it only from a secret manager, never on a command line |
| `MC_TELEGRAM_OWNER_ID`, `MC_TELEGRAM_GROUP_ID` | (unset) | Values for `0to1 connect telegram --from-env` |
| `MC_LAPTOP_HOST`, `MC_LAPTOP_USER`, `MC_LAPTOP_HANDOFF_DIR` | (unset) | Values for `0to1 connect laptop --from-env` |
| `MC_VIDEO_INSTALL` | no | `1` = a non-interactive setup also runs the video crew's installer |
| `DESIGN_HOME` | `~/projects` | Parent folder of design projects (design crew) |
| `BRAND_STUDIO_OUT` | `~/brand-studio-output` | Output folder of the `brand-studio` skill |

`0to1 setup --help` lists the variables that setup reads. `0to1 connect --help` lists the variables that `--from-env` reads for each service.

## Files in the home folder

| Path | What it holds |
|---|---|
| `config.json` | Settings |
| `secrets/` | Secret files (folder 0700, files 0600) |
| `engine/` | The engine's own data: chats, tasks, logs, plugins |
| `bin/` | The engine binary and the model shims. First on every agent's PATH. Also `obscura`, when you connected it |
| `playbook/` | Your rendered founder harness and rules |
| `handoffs/` | Notes for you. Done notes move to `handoffs/done/` |
| `memory/` | Shared chat memory |
| `private/` | Private mode: its own config folder and the egress log |
| `crews/video/` | The video crew, when you turned it on |
| `packs/` | Downloads of git skill packs, one folder per pack |
| `backups/`, `logs/`, `run/`, `state/` | Backups, logs, process files, small state files. `state/setup.json` holds the status of each setup step. `state/import.json` records what `0to1 import` copied. `state/packs.json` records pack installs and links |
