# Chat memory

Claude Code keeps its memory per folder, and every Mission Control chat has its own folder.
Without this module, a fact you teach one chat is invisible to all other chats, and each new chat starts blank.

This module gives you:

- **One shared memory.** Every chat reads and writes the same folder: `<home>/memory/shared/`.
- **A "Recent chats" list.** Each new session sees the last chats: label, last active, one-line summary, and the summary file.
- **Chat summaries.** A cheap model writes a short note per chat (goal, decisions, open items, files).
- **Search.** `0to1 memory search "<words>"` ranks facts and chat summaries.

Task workers keep their per-repository memory. They also get the shared index at session start.

## Commands

| Command | What it does |
|---|---|
| `0to1 memory list` | Show saved facts and recent chat summaries |
| `0to1 memory search <words>` | Find facts and chats. Prints file paths and matching lines |
| `0to1 memory summarize` | Write summaries for chats that changed since the last run |
| `0to1 memory garden` | Summarize, remove duplicate facts, repair and shorten the index |
| `0to1 memory migrate --from <dir>...` | Copy facts from older memory folders into the shared one |
| `0to1 memory migrate --from-claude` | Find those folders in your Claude config folder and copy them |

`migrate` copies. It never changes or deletes the source folders. You can run it again safely.

## Run it every night

`0to1 memory garden` is safe to run at any time. Choose one way to schedule it:

- **cron:** run `crontab -e` and add
  `15 3 * * * 0to1 memory garden >> ~/.0to1/logs/memory.log 2>&1`
- **Jobs plugin (dashboard):** add a daily job with the command `0to1 memory garden`.
- **Ops watcher:** if the ops module is on, add `0to1 memory garden` to its daily commands.

Each run summarizes at most 20 chats (`--limit N` changes this). Summaries use the model in
`memory.summarize` (default `haiku`) through your own Claude account, so each run uses a small amount of your plan.

## Settings

| Key | Default | Meaning |
|---|---|---|
| `memory.shared` | `true` | All chats share one memory folder. `false` keeps memory per chat folder |
| `memory.roster` | `10` | Number of recent chats a new session sees. `0` = off |
| `memory.summarize` | `haiku` | Model for chat summaries |

Change one with `0to1 config set memory.roster 5`, then run `0to1 setup`.

## Privacy

- Private chats are never summarized. The summarizer does not open anything in `<home>/private/`.
- A chat folder that is pinned to private mode is skipped. If a chat becomes private later, its old summary is removed on the next run.
- Before chat text goes to the summary model, key-shaped strings are removed.
- A private session gets no roster and no shared index.

## How it works

- `0to1 setup` writes two Claude settings files: `<home>/memory/settings-chat.json` and `settings-task.json`.
  The model launcher adds the right one to each session.
- The chat file sets `autoMemoryDirectory` to the shared folder. Both files add a `SessionStart` hook that prints the roster.
- Claude loads only the first 200 lines or 25 KB of `MEMORY.md`. `garden` keeps the index below that.
  Facts that do not fit move to `MEMORY-overflow.md`. Search still finds them.
- Duplicate facts are moved to `shared/.trash/`, not deleted.

## Files

```
<home>/memory/
  shared/MEMORY.md        index: one line per fact
  shared/<fact>.md        one fact per file
  chats/<chat-id>.md      one summary per chat (15 lines or less)
  settings-chat.json      Claude settings for chats
  settings-task.json      Claude settings for task workers
```
