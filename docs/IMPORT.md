# Bring in your Claude Code setup

You already use Claude Code. This page shows how Mission Control uses what you have: skills,
agents, rules, `CLAUDE.md`, plugins, MCP servers, project memories and past conversations.

## What you get without doing anything

On the same machine, dashboard agents run with your own `~/.claude`. They already have your
skills, agents, rules, `CLAUDE.md`, plugins and the MCP servers you added to Claude Code.

You need `0to1 import` for five other things:

| You want | Command |
|---|---|
| See what you have | `0to1 import --list` |
| Mission Control runs on a server, your setup is on your laptop | `0to1 import --from laptop` |
| Use your skills and MCP servers in private sessions | `0to1 import --private` |
| See your own agents in the dashboard role menu | `0to1 import --roles` |
| Give all chats the facts from your project memories | `0to1 import --memory` |
| Continue a past conversation in the dashboard | `0to1 import --chats` |

`0to1 import` with no option is the guided version. It shows the list, then asks one question per
part. You can skip each part. It is the same as step 6 of `0to1 setup` and as `0to1 connect import`.

## 1. See what you have

```
0to1 import --list
0to1 import --list --json
```

The list has:

- skills, agents, rules and `CLAUDE.md` from `~/.claude`
- plugins and the marketplace each one came from
- MCP servers of Claude Code (`~/.claude.json`) and of the Claude Desktop app
- project memory folders (`~/.claude/projects/*/memory`)
- the newest conversations: date, size, folder, first prompt, session id (`--limit N` shows more)

For an MCP server the list shows its name, its program, and the names of its key variables.
It never shows a key, a header, an argument value or the query part of an address.

## 2. Copy your setup from your laptop to a server

First connect the laptop: `0to1 connect laptop`. Then:

```
0to1 import --from laptop --dry-run     # show the plan, change nothing
0to1 import --from laptop               # ask before each part
0to1 import --from laptop --chats       # also offer to copy your conversations
```

What it does, in order:

1. **Skills, agents, rules, `CLAUDE.md`, project memory files.** It copies them into `~/.claude`
   on the server with rsync over SSH. It never replaces a file or folder that exists. It lists
   those names as "already here". Yours stay as they are.
2. **Plugins.** It lists the plugins of the laptop. After you agree, it runs
   `claude plugin marketplace add <source>` and `claude plugin install <name>@<marketplace>` on the
   server. A plugin from a local folder on the laptop cannot be installed this way. Install it by hand.
3. **MCP servers.** It copies each server definition without its keys. For each key it asks you
   with hidden input and puts the key in the Mission Control secret store. Then it registers the
   server with `claude mcp add --scope user <name> -- <0to1> with-tools <command> …`. The key
   stays in the secret store. It is not in `~/.claude.json`.
4. **Conversations** (only with `--chats`). It shows the number of files and the size first.
   It copies the conversation files only, not the logs of subagents.

It leaves out a server when the server has a secret in its arguments or needs a secret header.
The output names each such server. Add it by hand.

Without a terminal, add `--yes`. A key then comes from the environment variable of the same name.
A server with a missing key is still added. The output shows the command that adds the key:
`0to1 secret set <NAME> tools`.

Take the copy back at any time:

```
0to1 import --undo
```

This removes the files that the import copied, and the MCP servers that it registered. The record
is in `<home>/state/import.json`. Plugins, keys, shared memory facts and dashboard chats stay.

## 3. Private mode

Private sessions use their own, separate Claude config. They do not see your `~/.claude`.
Choose what they may use:

```
0to1 import --private
0to1 import --private --skills writing,review --mcp search    # without questions; "" clears a list
```

- Mission Control stores the names only (`private.importedSkills`, `private.importedMcp`).
- A server that needs a key starts through `0to1 with-tools`. The key comes from the secret store.
  With a terminal, the command can copy the key from your Claude Code config into the secret
  store, after you agree. Without a terminal, add it with `0to1 secret set <NAME> tools`.
- The choice applies to the next private session.

**Privacy.** A tool that a private session uses can see that private chat. An MCP server can send
what it sees to its own service. Pick only tools you trust. The egress guard of private mode
still blocks Anthropic hosts.

## 4. Role menu

```
0to1 import --roles
0to1 import --roles --agents designer,researcher    # without questions; "" clears the list
```

Your agents from `~/.claude/agents` appear in the role menu of the dashboard. Mission Control links
the files; it does not copy them. If the dashboard already has a role with the same name, that role
stays and yours is skipped. A running dashboard shows the new roles after `0to1 restart`.

## 5. Memory

```
0to1 import --memory
0to1 import --memory --dry-run
```

This copies the facts from every `~/.claude/projects/*/memory` folder into the shared memory of
all chats (`<home>/memory/shared`). It skips a fact when shared memory has one with the same name.
It never changes or deletes your folders. It is the same as `0to1 memory migrate --from-claude`.

Summaries of past conversations are not made here: `0to1 memory summarize` reads dashboard chats
only. A conversation that you continue in the dashboard (next section) gets a summary like any
other chat.

## 6. Continue a past conversation in the dashboard

The dashboard must run (`0to1 start`).

```
0to1 import --chats                          # list, then choose
0to1 import --chats --session <session id>   # one conversation, without questions
```

The new dashboard chat starts in the folder of the conversation and loads its history. It is a
copy ("fork") with a new session id. The original conversation is never changed. You can still
open it with `claude --resume`.

- Claude Code stores conversations per folder. If the folder is not on this machine (for example
  a conversation copied from your laptop), name a folder that exists:
  `0to1 import --chats --session <id> --cwd <folder>`. Mission Control then puts a copy of the
  conversation file under that folder's name.
- The dashboard writes its hook settings into the folder of the chat, as it does for every chat
  that you start in a folder of your own.
- An older engine build cannot do this. The command then says so and removes the empty chat it
  made. Update with `0to1 update`.

## Setup without questions

For `0to1 setup --yes` and `0to1 connect import --from-env`:

| `MC_IMPORT` | What happens |
|---|---|
| not set | The step is recorded as skipped. |
| `local` | Project memories are folded into shared memory. Nothing else. |
| `laptop` | Skills, agents, rules, `CLAUDE.md` and memory files are copied from the laptop (nothing is replaced). Then the memories are folded in. |

These safe defaults add no roles, no private-mode tools, no plugins, no MCP servers and no chats.
Do those with the commands above.

## Privacy notes

- Everything stays on your machines. The laptop copy goes over your own SSH connection.
- Keys are never command-line arguments, and never go into `config.json` or `import.json`.
  They go into `<home>/secrets/tools.env` (mode 0600).
- The import reads your Claude Code config. It writes to `~/.claude` only in `--from laptop`
  (new names only) and in `--chats --cwd` (one new copy of a conversation file).
