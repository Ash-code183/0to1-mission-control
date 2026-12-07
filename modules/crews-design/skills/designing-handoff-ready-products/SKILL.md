---
name: designing-handoff-ready-products
description: Use when a product, feature or flow must be designed end to end (brand, logo, flows, every screen and state, web and phone) into a design file that developers or their coding agents build from without asking questions; when the owner says "design the whole thing", "design the deposit / profile / front page", "make the phone version", "redesign this from competitor screenshots"; or when the design-reviewer reports that a build or design needs new flows, states or brand work.
---

# Designing handoff-ready products

## Overview
A design file is done when a coding agent can build every state from it, and an independent reviewer finds no P0 or P1. Work in loops: design a round, render it, critique it, get an outside review, fix, repeat. The visual language comes from this product's brand, never from the last project, a competitor or a provider's widget.

## The loop
```dot
digraph loop {
  rankdir=LR;
  intake [label="1 Intake\nfacts, live app,\ncompetitors, providers"];
  brand [label="2 Brand → language\n(3 directions, pick 1)"];
  flows [label="3 Flows + state\ninventory (no blanks)"];
  boards [label="4 Boards\n(components first)"];
  critique [label="5 Render + self-critique\n(rubric)"];
  review [label="6 design-reviewer\n(design-file mode)"];
  done [label="7 Handoff file\n+ post-build audit", shape=doublecircle];
  intake -> brand -> flows -> boards -> critique;
  critique -> boards [label="P0/P1 found"];
  critique -> review [label="clean"];
  review -> flows [label="missing states/flows"];
  review -> boards [label="P0/P1"];
  review -> done [label="no P0/P1"];
}
```
Stop after 3 review rounds that still find P0/P1, and ask the owner the open questions instead.

## Size the work first
- **Outputs are fixed** (`references/handoff-standard.md`): a git project at `~/projects/<app>-design/` (`bash scripts/new.sh <app>`), HTML source in `src/`, built `design.html`, `states.json`, `shots/`, `DEV.md`, README.md as the resume point. The artifact is the published copy of `design.html`. Use a canvas only if the owner asks or the project already has one; Figma only if named.
- **Token rules**: never Read `design.html` or a whole board; read README.md, `states.json`, then one src file. Review one contact sheet per round, not every frame.
- **Cut to the core jobs** (3 to 5, e.g. sign in, add money, the main action, share, withdraw). Design them fully, every state, before anything secondary.
- **One area per round** (front page, then profile, then deposit…). Finish, render and review one area before the next.
- **Owner check-ins**: after the brand direction is picked (show 3, recommend 1), and after each area. Never more often.
- **Parallel work** only after tokens and shared components are locked: one subagent per area, same components.
- **Budget**: at most 3 review rounds per area. Reviews sample states per area (all P0-risk states: money, errors, empty, $0), not every frame.

## Phases
1. **Intake.** Product facts with assumed defaults (one batch of questions, never a drip). Capture the live app if one exists (`auditing-builds-against-design` scripts). Read owner screenshots (competitors, bugs) from the laptop handoff folder when a laptop is configured (see the `0to1-laptop-access` rule); otherwise ask the owner for the paths. Research the real providers the flows depend on (on-ramp, payments, chains, auth): their steps, limits, minimums, fees, countries. Design the provider's mechanics in our brand; never copy its look. With nothing to capture (new venture), use competitor apps as the reference set and say so. Regulated choices (custody, KYC, allowed countries, legal copy) are owner decisions: list them in Part 3 and mark "legal review needed"; design for the stated default.
2. **Brand → language.** No brand yet: `brand-studio` owns name, identity and logo. This skill owns the product UI language: follow `references/brand-to-language.md`: 3 genuinely different directions, scored, one recommended. Lock tokens with a reason for each. Logo system per context (web, phone bar, app icon, share card, favicon).
3. **Flows and state inventory.** Follow `references/state-inventory.md`. Every surface × user state × device × overlay × edge. Label every state (A1, P1, F1…). No blank cells.
4. **Frames.** Tokens in `src/00-tokens.css`, shared components in `src/10-components.js`, then one `src/20-<area>.js` per area that registers `frame({label, area, title, state, web, phone})`. One component = one look everywhere. Canvas projects: `~/.claude/skills/auditing-builds-against-design/references/design-canvas-notes.md`.
5. **Render and self-critique.** `python3 build.py`, then `node ~/.claude/skills/designing-handoff-ready-products/scripts/shots.cjs <dir> --labels <changed> --sheet` (exit 2 = a frame lacks web or phone). Look at the sheet, then any frame it flags. Run `references/critique-rubric.md`. Fix until no P0/P1.
6. **Independent review.** Call the `design-reviewer` agent in design-file mode (brief: project path, labels in scope, round). It must be a fresh agent (`subagent_type: "design-reviewer"`), never a fork of your context. Then a cold-build test: a fresh agent gets only the zip from `scripts/handoff.sh` and lists every question it would ask a designer. Pass = no questions except Part 3 items. Loop back.
7. **Handoff.** Every round ends with: README.md updated (version log, open decisions, next step), `DEV.md` "Changed in v<n>", `bash scripts/handoff.sh <dir>` (commit, tag, zip, laptop copy when configured), artifact republished. Who gets what: the Delivery table in `references/handoff-standard.md`. After the dev ships, call `design-reviewer` on the build.

## Calling the reviewer, and being called
- If you can spawn agents: `Agent(subagent_type="design-reviewer", prompt=<brief>)`.
- If you cannot (you are a subagent): end your report with a block the caller runs:
  `NEXT: design-reviewer | mode: design-file | project: ~/projects/<app>-design v<n> | scope: <labels> | round: <k>/3`
- The reviewer calls you (or returns `NEXT: designer`) when a fix needs new flows, surfaces or brand work. Take its fix file as the brief.

## Common mistakes (each one happened)
| Mistake | Instead |
|---|---|
| Flow looks like the provider's (Coinbase, Swapped) | Provider steps, our brand |
| Wrong or missing logos (chains, coins, teams) | Asset list per screen; render and check each loads |
| Web done, phone forgotten (or the reverse) | Every state on both; parity check |
| Deposit supports 5 chains, withdraw 1 | Symmetric flows have the same options |
| Unfilled orders, closed markets, $0 user not designed | State inventory, no blanks |
| Share cards "not sharable", points widget dull | Brand-moment test in the rubric |
| Search in top bar and bottom bar; crowded header | One home per action |
| Dead space, gaps, empty modal space | Render; compare content to frame; tighten |
| Same card drawn three ways on three pages | Components first, imported everywhere |
| Number with no label ("41%") | Every number says what it is |
| Asking a $0 user to trade | Each state's one action must be possible now |
| Copying the last project's dark + neon look | Language from this brand's directions |
| Sources only in the scratchpad; next session cannot find them | Project in `~/projects/<app>-design/`, git |
| One 230 KB HTML file, re-read every round | src split by area; read README + states.json |
| Canvas one time, HTML file the next, txt or md dev file | One standard: `references/handoff-standard.md` |
