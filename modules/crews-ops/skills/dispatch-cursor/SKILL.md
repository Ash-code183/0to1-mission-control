---
name: dispatch-cursor
description: Use when a Mission Control orchestrator or agent should hand work to Cursor (cursor-agent) instead of Claude — a second-opinion review of a Claude branch, a non-Claude model (Codex/GPT/Grok/Gemini), saving Claude plan usage, or when the user says "use Cursor", "fire a Cursor task/chat", "verifier", "second model".
---

# Dispatching Cursor from Mission Control

Needs: the `cursor-agent` CLI on PATH and a Cursor login or key (`0to1 secret set CURSOR_API_KEY core`).
If `cursor-agent` is missing, say so and stop. Do not swap in another tool without asking.

## When to pick Cursor (not Claude)
| Situation | Why Cursor |
|---|---|
| Review or verify a branch Claude wrote | A different model family catches different bugs |
| Claude plan usage is high (check the usage line in the dashboard) | Cursor bills a separate quota |
| User asks for a specific non-Claude model | Cursor hosts Codex, GPT, Grok, Gemini |
| Bulk, mechanical edits | Cheap fast models |

List the models your Cursor plan has: `cursor-agent --list-models`. The default model is the engine setting
`harnesses.cursor.model`.
Cursor does not read `~/.claude/CLAUDE.md`. To give Cursor agents the same output rules, copy
`cursor-rule.mdc` from the `explaining-like-karpathy` skill into `.cursor/rules/` in the repo.

## Commands
**New Cursor task** (own worktree + branch):
```bash
0to1 task create --harness-id cursor --title "<title>" --description "<goal>" \
  --repo-path <abs repo path> --base-branch <branch> --initial-prompt "<self-contained prompt>" \
  [--model <cursor model id>]
```

**Second opinion on a Claude task** (same worktree; an agent added with `0to1 add-agent` always uses the
task's own harness, so start a separate Cursor task on the existing worktree):
```bash
WT=$(0to1 task get --id <claude-task-id> --include worktree --json | jq -r .worktree)
0to1 task create --harness-id cursor --run-mode existing --worktree-path "$WT" \
  --repo-path <abs repo path> --title "Cursor review: <topic>" --description "Second-model review" \
  --initial-prompt "Review the diff vs <base> in this worktree. List bugs with file:line and severity. Do not edit files."
```

**Cursor chat** (no repo, no worktree — research, quick questions). `$MC_URL` is the dashboard address,
`http://127.0.0.1:7777` unless `server.port` was changed:
```bash
MC_URL=${MC_URL:-http://127.0.0.1:7777}
curl -s -X POST "$MC_URL/api/chats" -H 'Content-Type: application/json' \
  -d '{"harness_id":"cursor","label":"<short label>","prompt":"<first message>"}' | jq '{id,tmux_session,status}'
```
Add `"cwd":"<abs path>"` to run the chat inside a folder. Stop it:
`curl -s -X PATCH "$MC_URL/api/chats/<id>" -H 'Content-Type: application/json' -d '{"status":"stopped"}'`.

## Rules
- Write the prompt self-contained: Cursor does not see the orchestrator conversation.
- One objective per task. Tell a reviewer agent "do not edit" explicitly.
- After it finishes, read its output (`0to1 task get --id <id>`), then close the task.
