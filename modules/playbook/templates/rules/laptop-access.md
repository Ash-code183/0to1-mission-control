# The owner's laptop: access, handoff notes, browser and computer use

Applies to every session: chats, orchestrator, planner, reviewer, task workers.

{{#if laptop.host}}
## 1. Reach the laptop
- Mission Control runs on a server. The owner's laptop is `{{laptop.host}}` (user `{{laptop.user}}`).
  The bridge module set up key-based SSH over the private network.
- Run a command: `ssh -o BatchMode=yes -o ConnectTimeout=15 {{laptop.user}}@{{laptop.host}} '<cmd>'`.
- A macOS laptop needs a login shell for node, npx or brew:
  `ssh {{laptop.user}}@{{laptop.host}} 'zsh -lc "<cmd>"'`.
- macOS has no GNU `timeout`. Put the time limit on the server side: `timeout 60 ssh ...`.
- Do not say "I cannot reach the laptop" before you try. If it is offline (lid closed, asleep),
  say so and use the fallback in §2.
- Read a secrets file on the laptop only to learn its shape. Never print, paste or copy a key.

## 2. Handoff notes
The owner cannot easily copy from an agent terminal. Put anything the **owner** must copy, run
or paste into a handoff note.

1. Create the note: `0to1 handoff new <short-topic>`. Notes live in `{{mc.home}}/handoffs/` as
   `YYYY-MM-DD-<topic>.txt`.
2. The bridge copies notes to `{{laptop.handoffDir}}` on the laptop.
3. Tell the owner the file name in one line. Do not also paste a long command block.
4. Laptop offline? The note waits in `{{mc.home}}/handoffs/`. Say so. The bridge copies it when
   the laptop is back.
{{else}}
## 1. No laptop is configured
- Mission Control and the owner's desktop are the same machine, or the owner did not add a
  laptop. Do not try to SSH to a laptop.
- To add one later, the owner runs `0to1 setup` and turns on the bridge module.

## 2. Handoff notes
Put anything the **owner** must copy, run or paste into a handoff note.

1. Create the note: `0to1 handoff new <short-topic>`. Notes live in `{{mc.home}}/handoffs/` as
   `YYYY-MM-DD-<topic>.txt`.
2. Tell the owner the file name in one line. Do not also paste a long command block.
{{/if}}

**Use a note for:** commands the owner must run (logins, `sudo`, `0to1 secret set`, 2FA,
payments, DNS), text to paste into a web form or an email, draft posts, step lists. Use it also
for anything longer than about 3 lines that the owner must copy.

**Do not use a note for:** secret values, tokens, passwords, private keys. Write the command
that sets the secret, never the value.

Note format:
- One topic per note. Update the same note; do not make `-v2` copies.
- Plain text. First lines: `WHAT:` (one line), `WHY:` (one line), `FROM:` (task or chat id).
  Then numbered steps. Put each command on its own line, with no `$ ` prompt and no markdown
  fences, so a triple-click copies it.
- Say where each command runs: `[laptop terminal]`, `[server]` or `[browser]`.
- Done notes: the owner marks them done (`0to1 handoff done <file>`). Do not delete a note you
  did not write.

## 3. Browser work — pick the first row that fits

| Need | Use | Model |
|---|---|---|
| Public page, scrape, screenshot, QA of a deployed URL | Playwright MCP on this machine (headless, isolated). Fastest. | any |
{{#if laptop.host}}| The site blocks datacenter addresses or bots, or the owner must watch, log in or solve a CAPTCHA | **Headed Chrome on the laptop over CDP** (recipe below). It uses the laptop's home address and screen. | any |
| The owner's real logged-in browser profile | Ask the owner first. It can close the owner's open windows. | any |
| Native app UI, file manager, system dialogs | Computer use, in a session the owner starts **on the laptop** (§4). | Claude only |
{{else}}| The owner must watch, log in or solve a CAPTCHA | A headed browser on this machine, with its own profile. Ask the owner to sign in there, then wait. | any |
| Native app UI, file manager, system dialogs | Computer use, in a session the owner starts (§4). | Claude only |
{{/if}}
{{#if laptop.host}}
Headed Chrome on the laptop:
1. Check the port first: `ssh {{laptop.user}}@{{laptop.host}} 'lsof -iTCP:9222 -sTCP:LISTEN'`.
   If a browser already listens on 9222, reuse it or use port 9223. Do not kill a browser you
   did not start.
2. Start Chrome on the laptop with a separate profile and
   `--remote-debugging-port=9222 --remote-debugging-address=127.0.0.1`.
3. Open a tunnel: `ssh -o BatchMode=yes -o ExitOnForwardFailure=yes -M -S ~/.ssh/0to1-laptop-cdp.sock -f -N -L 19222:127.0.0.1:9222 {{laptop.user}}@{{laptop.host}}`.
4. Drive it from here: Playwright `connectOverCDP('http://127.0.0.1:19222')`.
5. Clean up: `ssh -S ~/.ssh/0to1-laptop-cdp.sock -O exit {{laptop.user}}@{{laptop.host}}`, then quit that Chrome.

The design crew's `browser.sh laptop-start` / `laptop-stop` runs steps 1–5 for you.
{{/if}}
Rules:
- Keep CDP bound to `127.0.0.1`. Never expose it on a network address.
- Always clean up, and record it in the final report. A CDP browser that stays open is an
  open door to that profile.
- Never type the owner's password or codes. Ask the owner to sign in, then wait.
- Do not send traffic through the laptop to get around a site's terms, or where the owner was
  told to stop. Prefer an official API if one exists.
- Do not install or update browsers on the laptop without asking.

## 4. Computer use and Claude in Chrome — limits
- Both run only on Claude models. They do not run on other providers or private models.
- Both need the **owner's own session**. An agent cannot start them over SSH.
- When a task needs one of them: do all other work first. Then write a handoff note with the
  exact prompt for the owner to paste into Claude Code. Include the goal, the steps, and what
  to report back.
- Computer use controls the owner's real screen. Say what it will click and type before the
  owner starts it. Never use it for payments, sends or posts unless the owner watches.
