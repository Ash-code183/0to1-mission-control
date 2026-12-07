# Onboarding

This guide takes you from nothing to a first task. Do part A (laptop) or part B (server).
Parts C to F are optional and work in any order.

- [A. macOS laptop](#a-macos-laptop)
- [B. Ubuntu or Debian server (VPS)](#b-ubuntu-or-debian-server-vps)
- [C. Add the laptop bridge](#c-add-the-laptop-bridge-server-installs)
- [D. Telegram](#d-telegram)
- [E. Private mode](#e-private-mode)
- [F. First chat, first task, first schedule](#f-first-chat-first-task-first-schedule)

Words used here: **home folder** = `~/.0to1` (all your settings and data). **The dashboard** =
the web page of Mission Control.

---

## A. macOS laptop

1. Install the tools. Skip a line if you already have the tool.
   ```bash
   brew install node@22 git tmux
   ```
2. Install Claude Code and sign in.
   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   claude
   ```
   In Claude Code, type `/login` and finish the sign-in in the browser. Then type `/exit`.
3. Install Mission Control.
   ```bash
   curl -fsSL https://0to1.space/install.sh | bash
   ```
4. Answer the questions. The defaults are safe. Press Enter to accept a default.
5. Open the dashboard.
   ```bash
   0to1 open
   ```
6. Check the install.
   ```bash
   0to1 doctor
   ```
   Each problem comes with one line that fixes it.

To start Mission Control when you log in: `0to1 service install`.

---

## B. Ubuntu or Debian server (VPS)

Use a normal user, not `root`. Agents run shell commands as this user.

### B1. Install the tools

1. Install the system packages.
   ```bash
   sudo apt update && sudo apt install -y git tmux curl python3 python3-venv zip
   ```
2. Install Node.js 22.13 or newer. One way is the NodeSource package:
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt install -y nodejs
   ```
3. Install Claude Code.
   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   ```

### B2. Get a Claude token

A server has no browser, so it uses a long-lived token.

1. On a machine with a browser (your laptop), run:
   ```bash
   claude setup-token
   ```
2. Sign in when the browser opens. The command prints a token.
3. Keep the token for the next step. Do not paste it into a chat or a file.

### B3. Install Mission Control

1. Run the installer on the server.
   ```bash
   curl -fsSL https://0to1.space/install.sh | bash
   ```
2. When setup asks for the Claude token, paste it. The input is hidden.
   Setup stores it as the secret `CLAUDE_CODE_OAUTH_TOKEN` (mode 0600).
3. Keep the address `127.0.0.1` when setup asks where the dashboard listens.

To change the token later: `0to1 secret set CLAUDE_CODE_OAUTH_TOKEN core`.

### B4. Start at boot

```bash
0to1 service install
0to1 service status
```

On Linux this writes systemd user units. If your system cannot use them, the command writes
the unit files and prints the `sudo` commands for you to run.

### B5. Open the dashboard from your laptop or phone (Tailscale)

The dashboard has no login, and it can start shells. **Never open port 7777 to the internet.**
Do not add a firewall rule for it. Do not put it behind a public reverse proxy.
Use a private network instead.

1. Install Tailscale on the server and sign in.
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```
2. Install Tailscale on your laptop and phone. Sign in with the same account.
3. On the server, share the dashboard inside your private network only.
   ```bash
   sudo tailscale serve --bg 7777
   ```
   The command prints an address like `https://<server>.<your-tailnet>.ts.net`.
4. Open that address on your laptop or phone.
5. Check what is shared: `tailscale serve status`. Stop sharing: `sudo tailscale serve reset`.

Do **not** use `tailscale funnel`. Funnel publishes the page to the whole internet.

No Tailscale? Use an SSH tunnel from your laptop: `ssh -N -L 7777:127.0.0.1:7777 <user>@<server>`,
then open `http://127.0.0.1:7777`.

### B6. Check

```bash
0to1 doctor
0to1 status
```

---

## C. Add the laptop bridge (server installs)

The bridge connects a server install to your laptop. With it:

- handoff notes show up in a folder on your laptop (default `~/Desktop/0to1`);
- an agent can open a browser window on your laptop, so you can sign in to a site yourself;
- the design crew copies design bundles to the laptop.

You need: both machines on the same private network (Tailscale), and SSH from the server to
the laptop.

1. On a Mac laptop, turn on **System Settings → General → Sharing → Remote Login**.
2. On the server, make an SSH key if you have none: `ssh-keygen -t ed25519`.
3. Copy the public key to the laptop: `ssh-copy-id <laptop-user>@<laptop-host>`.
4. Test it from the server: `ssh -o BatchMode=yes <laptop-user>@<laptop-host> true`.
   No output and no password question means it works.
5. Run `0to1 setup` on the server and turn on the **bridge** module. Give it:
   | Setting | Meaning | Example |
   |---|---|---|
   | `laptop.host` | The laptop's name on the private network | `my-laptop` |
   | `laptop.user` | Your user name on the laptop | `alex` |
   | `laptop.handoffDir` | Folder on the laptop for notes | `~/Desktop/0to1` |
6. Run `0to1 playbook render`. The agent rules now know about the laptop.

The laptop sleeps sometimes. When it is offline, notes wait on the server. Read them with
`0to1 handoff list`.

---

## D. Telegram

With the Telegram module you run and watch agents from your phone. Each session gets its own
topic in a group. Only your user ID can give commands.

1. **Make the bot.** Open [@BotFather](https://t.me/BotFather) in Telegram. Send `/newbot`.
   Answer the questions. BotFather gives you a token.
2. **Find your user ID.** Send any message to `@userinfobot`. It replies with a number.
3. **Make a group.** In the group settings, turn on **Topics**.
4. **Add your bot to the group.** Make it an admin with the **Manage Topics** right.
5. **Find the group ID.** Forward a message from the group to `@userinfobot`.
   The ID starts with `-100`.
6. **Give these to Mission Control.**
   ```bash
   0to1 secret set TELEGRAM_BOT_TOKEN tools
   0to1 config set telegram.ownerId <your user ID>
   0to1 config set telegram.groupId <the group ID>
   0to1 setup
   ```
   In setup, turn on the **telegram** module.
7. **Restart and test.** Run `0to1 restart`. Send a message in the group.

Rules to know:
- One bot token has one reader. Do not use the same bot in another program.
- The bot answers only you (`telegram.ownerId`). Keep the group private.
- The bot never replies on your personal chats. It works only in its own group.

---

## E. Private mode

A private chat runs on a private model through your own key. It does not use your Claude
account. It has its own config folder, no shared memory and no telemetry. An egress guard blocks
the Anthropic hosts. Read the limits in [SECURITY.md](SECURITY.md#private-mode) first.

1. Get a key from the provider. The default provider is Venice: https://venice.ai/settings/api
2. Add the key. The input is hidden.
   ```bash
   0to1 keys add
   ```
   A daily key: `0to1 keys add --daily`. Daily keys are used first, the paid key last.
3. Start the private proxy.
   ```bash
   0to1 private up
   0to1 private status
   ```
4. Start a private chat.
   ```bash
   0to1 private            # the default model
   0to1 private models     # list the models
   ```
   In the dashboard, pick a **Private** entry in the model menu.
5. See which hosts a private chat contacted: `0to1 private egress`.

Your own endpoint instead of Venice:
```bash
0to1 config set private.provider openai-compatible
0to1 config set private.endpoint <url>
0to1 config set private.defaultModel <model id>
```

Check balances and usage: `0to1 keys balance`, `0to1 keys usage`.

---

## F. First chat, first task, first schedule

### First chat

1. Open the dashboard: `0to1 open`.
2. Start a new chat. Pick a role if you want one (designer, design-reviewer, planner).
3. Ask something small: "List the files in this folder and say what the project does."

A chat is one agent with no code branch. Use it for questions, research and plans.

### First task

A task is coding work. It gets its own git worktree and branch, so it cannot break your
working copy.

1. In the dashboard, make a new task. Pick the repo. Write the goal in plain words.
   Or use the command line:
   ```bash
   0to1 task create --title "Add a health endpoint" \
     --description "GET /health returns 200 and the version" \
     --repo-path "$HOME/projects/my-app"
   ```
2. Watch the worker in the dashboard. Or open its terminal: `0to1 attach`.
3. Read the report. It starts with the result. Then it has a table: task, status, evidence.
   "Not verified" means the worker could not run that check.
4. Review the diff in the dashboard. Merge the branch when you are satisfied.

For larger work, ask the planner first: "Plan this ticket: …". It writes a goal brief with
acceptance criteria. The orchestrator makes tasks from it.

If an agent needs you (a login, `sudo`, a payment), it writes a note:
```bash
0to1 handoff list
0to1 handoff show <file>
0to1 handoff done <file>
```

### First schedule

A schedule starts an agent at a set time.

1. In the dashboard, open **Schedules** and make a new one.
2. Pick what it does (for example a daily plan or a weekly update) or write your own prompt.
3. Set the time and the repo. Save it.
4. Run it once by hand to see the result.

Start with one schedule. Each run uses your Claude plan.

---

## Everyday commands

| Command | What it does |
|---|---|
| `0to1 status` | Show what is running |
| `0to1 open` | Show the dashboard address and open it |
| `0to1 doctor` | Check every part and print fixes |
| `0to1 logs -f` | Follow the log |
| `0to1 restart` | Stop, then start |
| `0to1 backup` | Save settings, chats, memory and notes to one file |
| `0to1 update` | Get the newest version. Your settings and secrets stay |
| `0to1 uninstall` | Remove links and services. Your data stays unless you add `--purge` |
