---
name: memory
description: Use when you learn a durable fact worth keeping for other chats (a user preference, a correction, a project decision, where something lives), when the user says "remember this", or when you need what an earlier chat decided or did ("what did we decide about X", "did we already try Y").
---

# Shared memory

All chats share one memory folder. A fact you save here is visible in every later chat.
Task workers keep their own per-repository memory, and they also see the shared index at session start.

## Save a fact only when all three are true

1. **Durable.** It will still be true next week. Not the state of the current task.
2. **Non-obvious.** You cannot get it from the code, the git history or a README.
3. **Reusable.** Another chat will need it.

Good: "The user wants a recommendation, not a list of options." "Deploys go through the staging branch first." "Approach X failed because Y. Use Z."
Bad: "Fixed the login bug today." "The file has 200 lines." Anything secret (keys, tokens, passwords): never.

## Before you save

1. Search first: `0to1 memory search "<words>"`.
2. If a fact with the same subject exists, edit that file. Do not make a second one.

## Fact file format

One fact per file in the memory folder. File name: short, lowercase, hyphens, `.md`.

```markdown
---
name: Staging before production
description: Every deploy goes to the staging branch first; production needs the owner's OK
metadata:
  type: project
---

Deploy to the `staging` branch first. Ask the owner before you deploy to production.

**Why:** A direct production deploy broke checkout once.

**How to apply:** For any deploy request, push to staging, show the preview link, then ask.
```

`metadata.type` is one of:

| Type | Use for |
|---|---|
| `user` | Who the user is and how they like to work |
| `feedback` | A correction or a confirmed way of working. Include **Why** and **How to apply** |
| `project` | Decisions, constraints and state of a project that the code does not show |
| `reference` | Where something lives: a dashboard, a document, an account, a command |

Then add one line to `MEMORY.md` in the same folder:

```markdown
- [Staging before production](staging-before-production.md) — deploys go to staging first; production needs an OK
```

Keep `MEMORY.md` an index only: one line per fact, at most ~150 characters per line. Claude loads only its
first 200 lines or 25 KB. Put the detail in the fact file.

## Find what earlier chats did

- The session start shows a "Recent chats" list with one line per chat and the path of its summary file. Read the file for decisions and open items.
- Search everything (facts and chat summaries): `0to1 memory search "<words>"`. It prints file paths and matching lines, best match first.
- List all facts: `0to1 memory list`. List all chat summaries: `0to1 memory list --chats`.

Chat summaries are written by a nightly job. A chat from the last hours can be missing.
Private chats are never summarized and never appear in search.

## Do not

- Do not save secrets, or personal data about other people.
- Do not save what the user asked you to forget. Delete the fact file and its index line.
- Do not trust an old fact blindly. If it names a file, a flag or a host, check that it still exists.
