# Where Mission Control runs: laptop or VPS

Mission Control runs on one machine. Agents work there, and the dashboard is a web page of that
machine. You choose the machine in step 2 of `0to1 setup`. You can move later.

## Laptop or VPS?

| | This laptop | A server (VPS) |
|---|---|---|
| Uptime | Agents work while the laptop is on and awake | 24/7. Agents keep working when you close the laptop |
| Cost | Free | About $5 to $20 a month for the server |
| Reach it from | This laptop only | Your laptop and phone, over a private network or an SSH tunnel |
| Privacy | Code and keys stay on your own machine | Code and keys are on a machine that you rent. Pick a provider you trust |
| Claude account | Uses the Claude Code login of the laptop | Needs a token: `claude setup-token` |
| What you need | macOS or Linux, Node.js 22.13+, git, tmux, Claude Code | A Linux server with SSH key login, plus the same programs |
| Good for | A first try. Work at your desk | Long tasks, Telegram control from your phone, a team of agents that never stops |

Start on the laptop if you are not sure. One command moves you to a VPS:

```bash
0to1 deploy <user@host>
```

## The server

Any provider works. You need:

- **Ubuntu 22.04 or newer, or Debian 12.** Other Linux systems work when they have the programs below.
- **2 GB of memory or more.** 4 GB is better for several agents at the same time.
- **SSH key login** for a normal user. Do not work as `root`.
- Node.js 22.13 or newer, git, tmux and Claude Code. `0to1 deploy` checks them and prints the
  install commands for your system.

Some optional tools need **glibc 2.35 or newer** (Ubuntu 22.04+, Debian 12+ have it) **or Docker**.
On an older system the Obscura browser runs from its Docker image. Everything else works without.

Keep the firewall of the provider closed, except for SSH (port 22). The dashboard needs no open port.

## Deploy from your laptop

1. Create the server. Add your SSH public key when the provider asks.
2. Test the login. This command must not ask for a password:
   ```bash
   ssh -o BatchMode=yes <user@host> true
   ```
   If it fails, send your key: `ssh-copy-id <user@host>`
3. Deploy:
   ```bash
   0to1 deploy <user@host>
   ```
4. Finish on the server. This is where you type the Claude token and your keys, hidden:
   ```bash
   ssh -t <user@host> 0to1 setup
   ```
   If the server answers `0to1: command not found`, use `ssh -t <user@host> .local/bin/0to1 setup`.

What `0to1 deploy` does:

| Step | What happens | Runs with sudo? |
|---|---|---|
| 1 | Tests the SSH key login | No |
| 2 | Checks node, git, tmux and claude on the server | No |
| 3 | Prints the install commands for what is missing. In a terminal it offers to run them, and asks before each command | Only after your "y" for that command |
| 4 | Copies this app to the server (`tar` through `ssh`) and runs its installer there | No |
| 5 | Runs `0to1 setup --yes` on the server with your name, your timezone and "this is a server" | No |
| 6 | Offers to save the server (`config deploy.host`) and to pair the laptop bridge | No |

Options:

| Option | Use |
|---|---|
| `--port <n>` | The SSH port of the server. Default: 22 |
| `--yes` | Ask nothing. It never runs sudo: it lists the missing programs and stops |
| `--from-web` | Install with the public installer (`curl -fsSL https://0to1.space/install.sh`) and not with a copy of this app |
| `--name`, `--timezone` | The basics for the server. Default: the values of this laptop |

**Secrets never travel through `0to1 deploy`.** It sends no token and no key: not as an argument,
not as an environment variable, not in its output. You type them on the server in step 4.

Step 4 of the table copies the app from your laptop. It needs no access to the source repository.
The engine binary is a separate download during setup. If that download fails, setup prints the
address and the command `0to1 setup --engine-bin <file>`.

### The laptop bridge

A server has no screen. The bridge copies handoff notes to your laptop and lets agents use a browser
on the laptop that you watch. For that, the **server must reach the laptop**. Tailscale is the
recommended way: both machines get a private name, and it works behind home routers.

`0to1 deploy` offers the pairing at the end when Tailscale runs on the laptop. It asks first, and it
says what it does:

1. It adds the SSH public key of the server to `~/.ssh/authorized_keys` on the laptop. The server
   can then log in to the laptop as you.
2. It runs `0to1 connect laptop` on the server with the Tailscale name of the laptop.

The laptop must accept SSH logins (macOS: System Settings → General → Sharing → Remote Login).
To pair later, run on the server: `0to1 connect laptop`. With Tailscale up, it lists your devices by
name, and you pick the laptop.

## Open the dashboard from your laptop or phone

The dashboard listens on `127.0.0.1` on the server. Keep it there. Two safe ways reach it.

### Tailscale (recommended)

Tailscale makes a private network between your own devices. The personal plan is free.

On the server:

```bash
0to1 connect tailscale
```

The command checks what is there and does only what is missing. It asks before each step:

| Step | Command it runs after your "y" | Note |
|---|---|---|
| Install | `curl -fsSL https://tailscale.com/install.sh \| sh` | The official installer. It asks for your sudo password |
| Connect | `sudo tailscale up` | Prints a login link. Open the link and sign in |
| Share the dashboard | `sudo tailscale serve --bg 7777` | Your port, if you changed it. The first time, Tailscale can print a link that turns on HTTPS for your network |

Then the dashboard is at `https://<machine>.<your-tailnet>.ts.net`. The command prints the address
and saves it (`0to1 config get remote.url`). Install Tailscale on your laptop and phone, sign in
with the same account, and open the address.

- Without a terminal (an agent runs the command), nothing is installed. The commands go into a
  handoff file (`0to1 handoff list`), and the step stays open.
- On macOS, install Tailscale from the Mac App Store or with `brew install --cask tailscale`, open
  the app and sign in. Then run `0to1 connect tailscale` again.
- See what is shared: `tailscale serve status`. Stop sharing: `sudo tailscale serve reset`.
- **Never use `tailscale funnel`.** Funnel puts the page on the public internet. Mission Control
  never turns it on, and `0to1 doctor` fails when it is on. Turn it off: `sudo tailscale funnel reset`.
- Every device and user of your Tailscale network can open the dashboard. If you share the network
  with other people, limit the server with Tailscale access rules.

### SSH tunnel (no Tailscale)

On your laptop:

```bash
ssh -N -L 7777:127.0.0.1:7777 <user@host>
```

Then open `http://127.0.0.1:7777`. The tunnel is open while this command runs.

To record this choice, run `0to1 connect tailscale` on the server and answer `ssh-tunnel`. It
installs nothing. Setup then shows the remote-access step as done.

## Check it

On the server:

```bash
0to1 doctor
```

| Check | Good | Warning or failure |
|---|---|---|
| remote: dashboard address | `127.0.0.1`, or the Tailscale address of the server | `0.0.0.0` or another address. Fix: `0to1 config set server.bind 127.0.0.1 && 0to1 restart` |
| remote: tailscale | Running, or you chose the SSH tunnel | Not installed or not connected. Fix: `0to1 connect tailscale` |
| remote: serve | Serve points to the dashboard port | Serve points to another port, or nothing is shared |
| remote: funnel | (not shown) | Funnel is on: a failure. Fix: `sudo tailscale funnel reset` |

These rows are part of the laptop bridge checks. They show on a server when the bridge is on.

## Security notes

- **Never open the dashboard port to the internet.** The dashboard has no login, and it can start
  shells on the server. Anyone who reaches the port controls your agents and your files.
- Do not add a firewall rule for the port. Do not put it behind a public reverse proxy. Do not set
  `server.bind` to `0.0.0.0`.
- Use Tailscale serve or an SSH tunnel. Both keep the port closed.
- Use SSH keys, not passwords, for the server. Use a normal user, not `root`.
- The laptop bridge lets the server log in to your laptop. Pair only a server that you control.
  To undo it, remove the server's line from `~/.ssh/authorized_keys` on the laptop.
- More: [SECURITY.md](SECURITY.md).
