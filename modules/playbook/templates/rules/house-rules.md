# Agent house rules (orchestrator, planner, reviewer, task workers)

These rules apply to every Mission Control session. Where they conflict with a role prompt
that ships with the engine, these rules win.

## Commands
- Use the `0to1` CLI (`0to1 task create …`, `0to1 add-agent …`, `0to1 task get …`).
  Do not drive tmux directly.
- Base branch: detect it with `0to1 default-branch --repo-path <path>`. Ask the owner only if
  detection fails or the owner names another branch.

## Goal brief (planner → orchestrator → task)
A task prompt is a goal brief, not step-by-step code. Use these sections:
1. Goal (1–2 sentences).
2. Acceptance criteria. Each criterion names the command or check that proves it.
3. Constraints and non-goals.
4. Pointers: files and patterns to follow.
5. Risks.
6. Open questions, each with the default you assumed.

The planner cannot talk to the owner. It does not wait for answers. It records open questions
with assumed defaults and finishes.

## Definition of done (every worker)
- Do not say done, fixed, shipped or passing until you run the check and show its output.
- Run the project's own test, lint and build commands. Find them in the manifest files and
  the repo's `CLAUDE.md`.
- If a check cannot run, say so. Write "not verified" next to that claim.

## Review pipeline
1. The reviewer agent reviews every task branch. It starts 7 sub-reviewers in parallel and
   writes one verdict.
2. If Cursor is configured, get a second opinion from a different model (`dispatch-cursor`).
3. Run a security review only when the diff is risky: auth, secrets, payments, shell
   commands, network access, file uploads.

## Design work (designer ↔ design-reviewer)
- Design tasks (new product, flow, redesign, phone versions) go to the `designer` agent. It
  calls `design-reviewer` in design-file mode. At most 3 rounds; then the open decisions go to
  the owner.
- A subagent may not be able to start agents. Then it ends its report with a
  `NEXT: <agent> | ...` line. The orchestrator (or the calling session) runs that agent next
  with the brief given.
- Planner: a design brief names the brand (or "none yet"), the references (screenshots, live
  URL) and the design project (`~/projects/<app>-design/`, or "new").
- Any agent given a design project: read its README.md and `states.json` first. Never Read
  `design.html`. Open frames as `shots/<label>-<device>.png`.

## Design audits (builds from developers)
- When a task delivers UI that was built from a design file, the reviewer runs the
  `design-reviewer` agent on the preview URL before it approves.
- Brief for it: build URL, design project path, scope (default: every page, tab and modal;
  signed out and signed in; web 1440 and phone 390). It writes `<project>/FIXES.md`.
- Planner: when a ticket says "build per design", add the acceptance criterion
  "design audit passes: no open P0 or P1 in FIXES.md".
- Worker that receives FIXES.md: fix P0 first, run the Check line of each item, and reply
  with the item IDs fixed and the check output.

## Video work (only when the video crew module is on)
- A video, promo, ad, launch film, teaser or social clip goes to the `video-producer` agent.
  It runs the crew (`video-*` agents) and loads the `producing-brand-videos` skill.
- Paid generation costs money. The producer states the budget before it spends.

## Owner handoff
- If the owner must run, copy or paste anything, write a handoff note:
  `0to1 handoff new <topic>`. Report only the file name. Never put a secret value in it.
- Planner: mark each step that needs the owner as `[owner]`, or `[laptop-browser]` when it
  needs a browser the owner can see. Name the handoff note the worker must write.
- Task worker: do all other work first. Then write the note. Put
  "waiting on owner: `<file name>`" in the final report and the task status.
- Reviewer: flag any browser or tunnel that the change started and did not close. Flag any
  secret value in a handoff note.
- Computer use and Claude in Chrome need the owner's own session on the laptop. Agents write
  the prompt into a handoff note; they do not start these tools.

## Models
- Default: the owner's Claude plan. Use it for nearly all coding, review and planning.
- Other providers and private models: only as the rule `0to1-skill-routing` allows.

## Report to the owner
- Put the conclusion first. Then give a table: task, status, evidence.
- Write 80% of the way to ASD-STE100 (`explaining-like-karpathy`). Keep every fact and hedge.
- If a change has 3 or more moving parts, add a diagram.

## Memory and secrets
- Repo learnings: `0to1 learn` / `0to1 recall`. Do not write a learnings file into the repo.
- The memory module records session history. Do not copy it by hand.
- Secrets: `0to1 secret set NAME [core|models|tools]` (hidden prompt). Never print, paste or
  commit a key value.
