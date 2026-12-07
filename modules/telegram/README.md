# Telegram

Run and watch every Mission Control session from your phone.

- **One topic per session.** In a Telegram group with Topics, each task, chat and agent gets its own topic. The topic name shows the status: 🟢 running · ⏸ idle · ⏳ needs you · ✅ done · ❌ failed.
- **Control topic.** A pinned 📌 Control topic holds a live board, the `/new` wizard and notices.
- **Live progress cards.** One card per turn, edited in place: the last tool steps, the todo list, the elapsed time, and `⏸ Interrupt` and `📋 Diff` buttons.
- **Approvals.** Approval cards get `✅ Approve` / `❌ Reject` / `✅ Always` buttons. To answer a question, reply to the question message.
- **Input with a queue.** A message in a session topic goes to that session. If the session is busy, the message waits until the turn ends.
- **Direct messages.** Commands, alerts and `/switch` work in a DM with the bot.

The client talks to the dashboard on this machine only. It opens no network port.

## Set up

1. Open **@BotFather** in Telegram. Send `/newbot`. Copy the token.
2. Send any message to **@userinfobot**. It replies with your user ID.
3. Make a group. Turn on **Topics** in the group settings.
4. Add your bot to the group. Make it an admin with the **Manage Topics** right.
5. Forward a message from the group to **@userinfobot**. The group ID starts with `-100`.
6. Turn the module on and give it the three values:

```sh
0to1 secret set TELEGRAM_BOT_TOKEN tools
0to1 config set telegram.ownerId <your user ID>
0to1 config set telegram.groupId <the group ID>
0to1 setup
0to1 restart
```

`0to1 setup` asks before it builds the client (it downloads npm packages into `modules/telegram/`).
On a server without a keyboard, set `MC_TELEGRAM_BUILD=1` for the setup run, or build by hand:

```sh
cd modules/telegram && npm ci --include=dev && npm run build
```

Needs Node.js 22.13 or newer and tmux.

## One reader per bot

Telegram allows only one program to read a bot's messages. The dashboard has a small built-in Telegram
gateway. **Do not run both on the same bot token.** If the built-in gateway has the same token, this
client refuses to start and `0to1 doctor` tells you. Use this client or the gateway, or make a second bot.

## Roles

Identity is the Telegram user ID. Unknown users get no answer.

| Role | Scope | Can |
|---|---|---|
| owner | everything (`telegram.ownerId`, or `/grant @user owner *`) | all commands, `/grant`, `/revoke`, chats |
| operator | one project | start and stop sessions, send messages, approve, answer |
| viewer | one project | read topics and progress. No input, no buttons |

A project is `repo:/abs/path` (tasks), `agent:<id>`, or `chats` (owner only by default).
Telegram cannot hide topics per user. If a teammate must not see a project, use a separate group.

## Commands

| Command | What it does |
|---|---|
| `/whoami` | Your ID and roles |
| `/inbox` | Sessions that need you or failed |
| `/tasks` · `/chats` · `/agents` | Lists |
| `/status` | Count per status |
| `/switch` (DM) | Choose the active session for plain DM text |
| `/new` | Wizard: kind → repo → model → prompt |
| `/stop` | Stop a task or chat |
| `/cost` | Usage totals |
| `/limits` | The models this install can use |
| `/model [name]` | Show or set your default model for `/new` |
| `/grant @user role project` · `/revoke @user project` | Owner only |
| `/cancel` · `/help` | |

In a session topic, any other `/text` goes to the session, so Claude slash commands still work.

## Good to know

- Final replies go through a saved outbox and are retried until Telegram accepts them.
- Key-shaped strings (API keys, bot tokens, private keys) are removed from everything the bot posts and logs.
- State is one SQLite file: `<home>/state/telegram.db`. Delete it to start clean (topics are made again).
- Logs: `0to1 logs telegram-telegram`.

## For developers

`run.mjs` maps the secret and config keys to the `MC_*` variables that `src/config.ts` reads, then starts `dist/main.js`.

```sh
npm ci --include=dev
npm run build        # TypeScript → dist/
npm test             # unit tests (vitest)
node --test test/*.test.mjs   # launcher, setup and doctor tests
```
