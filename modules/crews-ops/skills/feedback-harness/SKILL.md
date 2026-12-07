---
name: feedback-harness
description: |
  End-of-task verification gate. Walks back through claims made in the current
  task, demands evidence for each, surfaces unverified assertions, and writes
  a handoff note to ~/.claude/SESSION.md.

  Use when: about to declare a multi-step task "done", "shipped", "complete",
  "saved", "fixed", or "working". Use before any long pause or session end.
  Use when the user asks to "verify this", "feedback gate", "walk the harness",
  or "did we actually finish".

  Proactively invoke before any completion claim on work that involved 3+ tool
  calls or modified files outside the working directory.
allowed-tools:
  - Bash
  - Read
  - Write
  - Edit
---

# Feedback Harness — End-of-Task Gate

This skill operationalizes section 3 of `~/.claude/CLAUDE.md`. Run it when
you're about to claim a task is complete.

## The gate (5 steps)

### Step 1 — Enumerate claims
List every assertion of completion you're about to make. Examples:
- "Saved file X to Y"
- "Updated three files with new config"
- "Tests pass"
- "Site is live"

### Step 2 — Map each claim to evidence
For each claim, identify the tool call this turn that produced the evidence:

| Claim | Evidence | Status |
|---|---|---|
| Saved X to Y | `Write` returned "File created successfully at Y" | ✓ verified |
| Tests pass | (no test command ran this turn) | ⚠ unverified |
| Site is live | `Bash: curl -I https://...` returned 200 | ✓ verified |
| Three files updated | `Edit` succeeded for files 1 and 2; file 3 not touched | ✗ incomplete |

**Verification rule (moderate):** External effects (writes, deploys, commands,
opens, sends) need observed tool results. Conversational claims (research,
synthesis, opinion) are exempt but should cite sources.

### Step 3 — Restate
Rewrite the claims using the right epistemic register:

- ✓ verified → assert plainly: *"Saved to ~/Desktop/X"*
- ⚠ believed-complete → hedge: *"Believed to work; run `npm test` to confirm"*
- ✗ incomplete → name the gap: *"Two of three files updated; the third was skipped because…"*

### Step 4 — Update SESSION.md
Append to `~/.claude/SESSION.md` under today's date:

```markdown
## YYYY-MM-DD HH:MM — <scope>
- ✓ Verified: <one line per verified artifact, with path/URL/cmd>
- ⚠ Believed: <one line per believed-complete claim, with how to verify>
- □ Pending: <one line per surfaced-but-not-done item>
- ✗ Failed: <one line per approach tried that didn't work, with reason>
```

Skip this for trivial one-shot turns (single answer, single quick edit).
Update it when something concrete completes, fails, or gets surfaced.

### Step 5 — Surface the unverified to the user
End your response with a short, honest summary:

> **Verified:** X, Y · **Believed (not run):** Z · **Pending:** W

Never bury an unverified claim inside a completion message.

---

## Examples

**Good** (after writing a CV file):
> Saved CV to `~/Desktop/cv.html` (verified by Write). Opened in browser via `open` (verified by exit 0). The print-to-PDF rendering is *believed* to look right — I haven't actually printed it. Pending: ATS-friendly plain-text version.

**Bad** (the failure mode this gate prevents):
> "Done — saved your CV, formatted everything cleanly, and tested it prints well."
> *(only the first claim has evidence; the rest are vibes)*

---

## Failed-approach memory

If something didn't work and is worth remembering across sessions, also save it:
a repo fact with `0to1 learn`, anything else in shared memory (`0to1 memory`,
memory module). The body should be:

```
**What failed:** <approach>
**Why:** <root cause if known>
**How to apply:** <what to try instead next time>
```

This is the *other* half of the feedback loop — the harness captures what
worked in SESSION.md and what didn't work in memory.

---

## When NOT to invoke

- Single-turn factual answers (no claims to verify)
- Pure conversation / brainstorming (no external effects)
- When the user is mid-iteration and hasn't asked to ship anything
- When already invoked this turn

---

## Relationship to other skills

- `checkpoint` — heavier; for cross-branch / cross-workspace continuity. This skill
  is lighter and runs more often.
- `verification-before-completion` (superpowers) — overlaps in spirit; this skill
  adds the SESSION.md write and the explicit claim-ledger format.
- `learn` — manages project learnings; this skill feeds it.
