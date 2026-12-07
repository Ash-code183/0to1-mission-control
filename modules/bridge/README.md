# Laptop bridge

For installs where Mission Control runs on a **server** and you work on a **laptop**.

- **Handoff files on your desktop.** When an agent needs you to run or paste something, the note appears in a folder on your laptop (default `~/Desktop/0to1`).
- **A browser you can watch.** An agent on the server can drive a visible Chrome on your laptop: your home network address, your screen, your login.
- **The same rules on both machines.** Copy the playbook rules to the laptop's `~/.claude`.

The server reaches the laptop over SSH. A private network such as Tailscale makes that easy and safe.

## Pair

```sh
0to1 bridge pair
```

It asks for the laptop's name, your user name there and the handoff folder. Then it tests `ssh -o BatchMode=yes <laptop> true`.

If the test fails, it prints the steps to connect the machines (install Tailscale, `tailscale up`, turn on SSH login on the laptop, `ssh-copy-id`).
It never runs `sudo` for you. Add `--handoff` to get the steps as a handoff file.

## Commands

| Command | What it does |
|---|---|
| `0to1 bridge status` | Laptop online or not, open handoffs, last sync, browser tunnel |
| `0to1 bridge sync` | Push open handoffs to the laptop. Pull the ones you finished |
| `0to1 bridge browser open` | Start a visible Chrome for Testing on the laptop and print its CDP address |
| `0to1 bridge browser close` | Close the tunnel and that browser |
| `0to1 bridge rules-sync` | Copy the playbook rules to the laptop's `~/.claude`, after a backup |

## How handoffs sync

- Open handoffs (`<home>/handoffs/*.txt`) are copied to the laptop folder.
- **To mark one done on the laptop:** move the file into the `done` folder inside the handoff folder, or delete it. The next sync moves it to `handoffs/done/` on the server.
- A handoff you finish on the server (`0to1 handoff done …`) moves into `done` on the laptop too.
- The sync never deletes a file on the laptop.
- Laptop asleep or lid closed: the sync does nothing and reports no error. It catches up later.

### Automatic sync

When this module is on, the service `bridge-sync` runs the sync every 3 minutes. Start it with `0to1 restart`.
When the laptop is offline, it waits longer between tries (up to 15 minutes) and writes one log line.
Change the interval: `0to1 config set laptop.syncIntervalSec 300` (minimum 30). Logs: `0to1 logs bridge-sync`.

## The laptop browser

```sh
0to1 bridge browser open     # prints http://127.0.0.1:19222
0to1 bridge browser close
```

- The browser is Chrome for Testing with its own profile (`~/.0to1-browser` on the laptop). Your daily browser is not touched.
- Remote control listens on `127.0.0.1` on the laptop only. The server reaches it through an SSH tunnel that also listens on `127.0.0.1` only.
- If another program already uses port 9222 on the laptop, `open` stops and changes nothing.
- **Always close it when you are done.** An open control port is an open door to that browser profile. `0to1 doctor` warns while it is open.
- No Chrome for Testing on the laptop? Run this on the laptop: `npx playwright install chromium`
- macOS laptops are the tested path. Linux laptops work on a best-effort basis (the browser needs a running desktop session).

## Rules sync

`0to1 bridge rules-sync` copies the rendered playbook (`<home>/playbook/`) to the laptop:

- `~/.claude/0to1-playbook/CLAUDE.md` and `~/.claude/rules/0to1-*.md`
- one marked block at the end of the laptop's `~/.claude/CLAUDE.md`, added once
- a backup first, in `~/.claude/backups/0to1-rules-<time>/` on the laptop
- a checksum check of every file after the copy

Your own text in the laptop's `CLAUDE.md` and your own rule files are not changed.

## Settings

| Key | Default | Meaning |
|---|---|---|
| `laptop.host` | (empty) | Name or address the server uses for the laptop |
| `laptop.user` | (empty) | User name on the laptop. Empty = same as on the server |
| `laptop.handoffDir` | `~/Desktop/0to1` | Folder on the laptop. No spaces |
| `laptop.os` | found by `pair` | `darwin` or `linux` |
| `laptop.syncIntervalSec` | `180` | Seconds between automatic syncs |
