---
name: handoff
description: Use when the human must do something you cannot do yourself - log in to a service, run sudo, pass a CAPTCHA or 2FA, paste text into a form, approve a payment, change DNS, or copy anything longer than 3 lines. Write a handoff note with `0to1 handoff new` and report only the file name.
---

# Handoff: ask the human in one clear note

A handoff is a short text file with exact steps for the human. Mission Control shows it in the
dashboard and can copy it to the human's laptop. The human does the steps and marks it done.

## When to write a handoff

Write one when the next step needs the human:

- A login, a 2FA code, or a CAPTCHA.
- A command that needs `sudo` or a password.
- A secret that must be stored. The human runs the command. You never see the value.
- Text to paste into a web form, an email, or a post.
- A payment, a purchase, or a plan upgrade.
- A DNS change, or any change in an account you cannot reach.
- Any text longer than 3 lines that the human must copy.

Do not write a handoff for work you can do yourself. Finish all your own work first.

## How to write it

Use one command. Give one action per step. Put each command in its own flag.

```
0to1 handoff new "vercel login" \
  --what "Log in to Vercel on the server" \
  --why "The deploy needs an account session" \
  --step "Open a terminal on the server and start the login." \
  --server "vercel login" \
  --step "Open the link that the command prints. Approve the login." \
  --step "Tell me when the terminal says: Congratulations."
```

A command flag says where the command runs:

- `--laptop "<command>"`: the human's own computer.
- `--server "<command>"`: the machine where Mission Control runs.
- `--browser "<url>"`: a page to open.

A command flag belongs to the `--step` before it.

You can also pipe a full body on stdin:

```
0to1 handoff new "pay invoice" <<'BODY'
WHAT: Pay the domain invoice
WHY: The domain expires in 3 days

1. Open the billing page.
[browser] https://example.com/billing
2. Pay invoice 1042 with the company card.
BODY
```

`FROM` is filled in for you from the chat or task you run in.

## Rules

1. **Never write a secret value.** No API keys, tokens, passwords, or private keys. The command
   refuses text that looks like a secret. Write the command that stores the secret instead:
   `--server "0to1 secret set NAME tools"`. The human types the value at a hidden prompt.
2. One topic per handoff. To change a handoff, run `0to1 handoff new` again with the same topic
   on the same day. It updates the same file. Do not add `-v2` to the topic.
3. Write commands the human can copy as they are. Use no `$ ` prompt. Use the real value, not a
   placeholder, when you know it.
4. For a payment or a send, write the amount and the receiver in the step. The human decides.
5. After you write the handoff, tell the human in one line: `waiting on you: <file name>`.
   Do not paste the steps again in the chat.
6. Do not delete a handoff. The human marks it done. If your work made it obsolete, run
   `0to1 handoff done <file>` and say so.

## Other commands

- `0to1 handoff list`: open handoffs. Add `--all` to include done ones.
- `0to1 handoff show <file or topic>`: print one handoff.
- `0to1 handoff done <file or topic>`: mark it done.

Before you ask the human again, run `0to1 handoff list`. If your handoff is still open, wait or
work on something else.
