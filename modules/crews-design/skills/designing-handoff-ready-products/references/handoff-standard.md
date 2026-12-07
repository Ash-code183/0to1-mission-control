# Output and handoff standard

Every design job produces the same outputs in the same place. This keeps long sessions cheap and lets any agent pick up the work.

## Decision: HTML source, artifact as the view
| Option | Owner view | Dev agent can read it | Long-session cost | Verdict |
|---|---|---|---|---|
| Standalone HTML project (`src/` → `design.html`) | browser or artifact link | yes, plain HTML/CSS, works offline | edit one src file (~5–13k tokens), never the build | **default** |
| Claude design canvas (`*.dc.html`) | best (pan, zoom, comments) | no: private link, custom `x-dc` template syntax, runtime needed to render | one board = up to 44k tokens (a 154 KB profile board) | only if the owner asks, or the project already uses one |
| One hand-written HTML file | browser | yes, but must read it all | 230 KB = ~66k tokens per read | never |
| Figma | best | needs MCP or exports | n/a | only if the owner names it |

The artifact is a published copy of `design.html`, not a second design. Publish it after every round to the same URL (`Artifact` with `file_path` = `design.html`). Publishing reads the file from disk and costs no context. The Artifact tool only publishes files under the working directory or the session scratchpad: copy `design.html` (canvas: the `project/` folder) into the scratchpad, then publish that copy.

## Project folder (`bash scripts/new.sh <app>`)
`~/projects/<app>-design/` on the machine that runs Mission Control (set `DESIGN_HOME` to change the parent folder), a git repo. Never keep the only copy in a scratchpad: it is deleted with the session.
```
README.md     read first: version, links, brand brief, tokens + reasons, label scheme, version log, open decisions, next step (≤80 lines)
src/          00-tokens.css · 10-components.js · 20-<area>.js (one per area) · 90-app.js (routing, do not edit)
design.html   built by build.py. Never Read it.
states.json   built by shots.cjs: every label, area, state, devices, shot paths, URLs
shots/        <label>-<device>.png per frame; sheet-<device>.png per review
DEV.md        dev file (markdown, sectioned so agents read one area)
reviews/      r<k>.md design-file reviews · FIXES.md build audits
dist/         <app>-design-v<n>.zip (not in git)
```
Canvas projects use the same folder: `canvas/` replaces `src/`, and README.md holds the canvas link.

## Frame contract
Each state is `frame({label, area, title, state, web, phone, na})` in an area file. One label covers both devices; `na: {phone: 'reason'}` when one device does not apply. `shots.cjs` exits 2 on a parity gap. Every frame opens alone at `design.html?only=<label>&device=phone`; reviewers and dev agents use that URL.

## Token rules (long sessions)
1. Start or resume: read README.md, then `states.json` (or only the labels you need). Not the design, not old shots. Do not read the scripts, `90-app.js` or `shell.html`: run them; their header comment says the flags (`head -8 <script>`).
2. Find a state with `grep -n "label: 'P3'" src/`; read only that file, or only those lines.
3. Bump `Version:` in README.md at the start of a round (the build stamps it on every frame). Edit src, `python3 build.py`, then `node scripts/shots.cjs . --labels <changed> --sheet`. Look at the sheet (one image) first; open single shots only where the sheet shows a problem.
4. Subagents get paths and labels, never pasted HTML. They return ≤30 lines plus file paths.
5. End of each round: update README.md (version log, open decisions, next step), then `bash scripts/handoff.sh <dir>` (git commit + tag `v<n>`, zip, copy to the laptop handoff folder when a laptop is configured; `LAPTOP_HOST=none` skips the copy).

## Dev file (DEV.md)
Template in the project. Header: WHAT, WHY, FROM, DESIGN (file, link, version, states.json, shots), "FOR A CODING AGENT". Then **Changed in v<n>** (labels and item IDs: devs re-read only this on a new version), Part 1 message, Part 2 build list by area (each item: frames, exact copy, tokens, Check), QA checklist, Part 3 owner must confirm. Values not confirmed show in frames as `C.tbc('value')` (dashed amber chip). This includes copy the owner gave that depends on a provider ("about 10 minutes"): chip it and list it in Part 3.

## Delivery
| Receiver | Gets |
|---|---|
| Owner | artifact link + one line on what changed |
| Our coding agent (a Mission Control task) | project path + "read DEV.md 'Changed in v<n>', then your area" |
| Outside dev or their agent | `dist/<app>-design-v<n>.zip` (README, DEV.md, design.html, states.json, shots, src) via the owner; the artifact link is for people only |
| design-reviewer | project path + labels in scope + round number |

## Cold-build test (before handoff)
A fresh agent gets only the zip. Ask: "List every question you would need answered to build this." Each question is a gap. Pass = no questions except Part 3 items.
