---
name: auditing-builds-against-design
description: Use when a developer (in-house or outside) ships a build, preview URL or PR and it must be checked against a design file, canvas or Figma before it is accepted; when the owner says "audit the site against our designs", "find the gaps", "what did the dev miss", "make a fix list for the dev"; or when a fix list must be handed to another coding agent together with the design file.
---

# Auditing builds against design

## Overview
Compare the live build with the design, then send back two things: an updated design file (new states for every fix) and a fix file another agent can execute. The highest-value findings are not pixel gaps. They are facts that disagree between screens, copy that promises what the build cannot do, and states that let users lose money or trust.

## Quick reference
| Phase | Output | Detail |
|---|---|---|
| 1 Scope | list of surfaces × {signed out, signed in} × {web 1440, phone 390} | every tab, filter, modal, sheet, menu; not only the home page |
| 2 Capture | screenshots + JSON per state | `scripts/capture.cjs`, `scripts/browser.sh` |
| 3 Sign in | owner signs in in a headed browser on the laptop | `browser.sh laptop-start <url>`, then ask the owner and wait |
| 4 Compare | findings tagged GAP / BETTER / EXTRA / NOT TESTED | run every check in `references/audit-checklist.md` |
| 5 Self-audit | findings against OUR design | same checklist, applied to the canvas |
| 6 Fix design | new rule/state boards, rendered and checked | `references/design-canvas-notes.md` |
| 7 Fix file | `FIXES.md` in the design project: Now / Fix / Design / Check per item, P0 first | `references/fix-file-template.md` |
| 8 Close | browsers stopped, verified claims only | `browser.sh local-stop`, `laptop-stop` |

## Process
Tools live in `~/.claude/skills/auditing-builds-against-design/scripts/` (below: `$S`). Run them through `bash` / `node`. Keep screenshots and JSON in the session scratchpad; copy only the shots a fix item cites to `<project>/audit/<date>/`.

**Design project**: `~/projects/<app>-design/` (standard: `~/.claude/skills/designing-handoff-ready-products/references/handoff-standard.md`). Read its README.md and `states.json` first; never Read `design.html`. Design shots for a label: `<project>/shots/<label>-<device>.png`, or `design.html?only=<label>&device=phone` at the same viewport as the build capture. No project yet (design is a canvas link or Figma)? Create one with `bash ~/.claude/skills/designing-handoff-ready-products/scripts/new.sh <app>` and record the link in README.md.

1. **Scope.** Open the nav, every tab, every filter chip, every button that opens a modal, sheet, popover or menu. Write the list before capturing. Each surface is captured signed out and signed in, at 1440×900 and 390×844 (`--mobile`).
2. **Capture signed out** with the local headless browser: `bash $S/browser.sh local-start`, then `node $S/capture.cjs --url <u> --out <dir>/<name> [--mobile --w 390 --h 844]`. Use `--mode slices` for long pages; `--act` to click open modals. Keep the JSON: it holds text, buttons, console errors.
3. **Sign in.** `bash $S/browser.sh laptop-start <url>`, then tell the owner: "Chrome is open on your laptop. Sign in, then reply 'signed in'." Wait. Capture with `--cdp <the cdp URL that laptop-start printed> --reuse`; add `--mobile --w 390 --h 844` for phone (same login). The login stays in that browser profile for the next audit. If states need money or history (portfolio, orders, withdraw), ask the owner for a funded test account; otherwise list those states under NOT TESTED. Never type passwords or codes for the owner. Never click buy, deposit, withdraw, send, post or delete.
4. **Compare.** Read every screenshot yourself. Run every section of the checklist; the consistency and trust sections first. Record each finding with the exact live text and numbers and the URL.
5. **Self-audit the design.** Run the same checklist on the design boards. When the design is wrong, say so and fix it too.
6. **Fix the design file.** Say in one line before you publish: it creates a new version of the owner's design file (versioned, reversible). Add states that show each fix (a rules board: one card per rule, each with a note of what live does today). Update existing boards when the design was wrong. Copy KEEP items (live is better) into the design too. HTML project: add frames in `src/` (a rules area, e.g. `20-rules.js`), `python3 build.py`, `node ~/.claude/skills/designing-handoff-ready-products/scripts/shots.cjs <project> --labels <new> --sheet`, look at the sheet, republish the artifact. Canvas: `references/design-canvas-notes.md`.
7. **Write the fix file.** Use the template. Priority: P0 = money or trust, P1 = wrong or confusing, P2 = polish. Every item has Now, Fix, Design (board + state label), Check. Fix IDs use one letter that no design label uses (e.g. H1, H2; design labels are R, K, P…). Add a KEEP list (live is better), a NOT TESTED list, and owner-confirm placeholders. Write it to `<project>/FIXES.md` (update the same file each audit; newest audit on top). Then `bash ~/.claude/skills/designing-handoff-ready-products/scripts/handoff.sh <project>`: it commits, zips, and copies the bundle to the laptop handoff folder when a laptop is configured and online. With no laptop, tell the owner where the zip is with `0to1 handoff new`. If the owner wants a link to send, publish FIXES.md as a page too.
8. **Close.** Stop every browser, tunnel and server you started. Report what is verified, what is believed, what was not tested.

## Common mistakes
| Mistake | Instead |
|---|---|
| Auditing only the home page and one market | Scope every tab, chip and modal in step 1 |
| Pixel nitpicks first (padding, hex values) | Consistency and trust checks first; pixels are P2 |
| "Card and ticket look fine" from separate screenshots | Put the same fact from each screen side by side in a table |
| Treating the design as always right | Self-audit; fix the design when live is better or the design is wrong |
| "Adopt in canvas" as a note | Add the state to the design file so the dev's agent can see it |
| Fix items without a check | Every item ends with a Check the dev's agent can run |
| Inventing values (fees, thresholds, payout times) | Put them in owner-confirm placeholders |
| Leaving the laptop browser or tunnel open | `browser.sh laptop-stop`; report it |
| Reading the whole design file to compare | Compare by label: build capture vs `shots/<label>-<device>.png` |

## Design-file mode (no build yet)
When the designer asks for a review, there is no build. Read README.md and `states.json`; render the labels in scope with `shots.cjs --sheet` and review the sheets, opening single shots only where needed. Check the state inventory (`~/.claude/skills/designing-handoff-ready-products/references/state-inventory.md`) has no blank cells, run that skill's `critique-rubric.md` and checklist sections A–E on the boards. Do not edit the design. Write findings to `<project>/reviews/r<k>.md` and return the verdict plus that path ("handoff-ready" only with no P0/P1).

## When the fix needs a designer
New flows, new surfaces, missing state families or brand problems go to the `designer` agent (your fix file is its brief). Small fixes you make yourself. At most 3 rounds, then the owner decides.

## Delegating
Other sessions call the `design-reviewer` agent (Agent tool, `subagent_type: "design-reviewer"`; available in sessions started after it was added) with: build URL, design project path (or design link), which labels or surfaces to cover. The agent follows this skill.
