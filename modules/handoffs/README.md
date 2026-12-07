# Handoffs

Some steps need you: a login, `sudo`, a CAPTCHA, a payment, text to paste into a form.
When an agent reaches such a step, it writes a **handoff**: one short text file with the exact
steps. You do the steps and mark the handoff done.

## Where the files are

```
~/.0to1/handoffs/2026-01-31-vercel-login.txt        open
~/.0to1/handoffs/done/2026-01-31-vercel-login.txt   done
```

A file looks like this:

```
WHAT: Log in to Vercel on the server
WHY: The deploy needs an account session
FROM: chat:abc123

1. Open a terminal on the server and start the login.
[server] vercel login
2. Open the link that the command prints. Approve the login.
```

Each command is on its own line. The tag says where to run it: `[laptop]`, `[server]` or
`[browser]`.

## Commands

| Command | What it does |
|---|---|
| `0to1 handoff list` | Shows open handoffs. `--all` adds done ones. `--json` prints JSON. |
| `0to1 handoff show <file or topic>` | Prints one handoff. |
| `0to1 handoff done <file or topic>` | Moves it to `done/`. |
| `0to1 handoff new <topic> --what … --why … --step …` | Writes a handoff. Agents use this. |

`handoff new` also takes `--laptop`, `--server` and `--browser` after a `--step`. Each one adds a
command line to that step. The same topic on the same day updates the same file.

## In the dashboard

1. Open **Settings**.
2. Find the card **Handoffs: waiting for you**. It lists the open handoffs. Each command is in
   its own block, so you can select and copy it.
3. Click **Mark handoff done**. Type the file name or the topic.

The dashboard also serves JSON:

- `GET /api/p/handoffs/list?status=open|done|all`
- `GET /api/p/handoffs/show/<file>`
- `POST /api/p/handoffs/done/<file>`

## No secrets in handoffs

A handoff never holds a key, a token or a password. The command refuses text that looks like one:
`sk-…`, `ghp_…`, `xox…`, `AKIA…`, or a long value after `KEY=` or `TOKEN=`.
The agent writes the command that stores the secret. You type the value at a hidden prompt:

```
0to1 secret set NAME tools
```

## Tests

```
node --test modules/handoffs/test/*.test.mjs
```
