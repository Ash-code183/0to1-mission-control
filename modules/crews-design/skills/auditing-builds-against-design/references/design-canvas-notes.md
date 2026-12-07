# Updating the design file

The fix file points at design states by label. Each fix the dev must build needs a state in the design file they can open.

## What to add
- **Rules board**: one card per rule (R1, R2…). Each card has: a label line ("R10 · Sports, final: locked while it settles"), the correct component, and a grey note "Live today: …" with the bug it replaces. Top-align cards in the grid so short cards do not stretch.
- **States board** per surface that changed (K1–K4 web, C1–C4 phone): the full page in each state, with a label above each frame.
- **Edits to existing boards** when the self-audit finds the design wrong. Keep the old state labels so earlier fix items still point to the right place.

## Claude design canvas (`*.dc.html` + `canvas.json`)
- Read the live artifact first (`Artifact` action `read`), or confirm the local files match it. Local build sources can be older than the published file; rebuilding from a stale source once wiped a whole state.
- Board syntax: `<x-dc>` template with `{{holes}}`, `<sc-if value>`, `<sc-for list as>`, `<dc-import name="Other" prop-name="{{v}}">` (kebab-case props), and a `class Component extends DCLogic { renderVals() { … } }` script. Every hole must get a value in every state: start each data object from a blank default.
- One component, many states: put the cards and page in one board with props (`tab`, `phone`, `frameH`), then make thin wrapper boards that import it per state. Fixes then apply everywhere at once.
- Publish: `Artifact` with `url`, `root` = the canvas folder, `file_path` = `project/canvas.json` (required), and `files` = only the boards that changed. New boards also need an entry in `canvas.json` (x, y, w, h, title) placed below existing boards.

## Render before you publish
1. Download the runtime once: `Artifact` read with `path` for the type's `dc-runtime.js`; save it as `support.js` next to the boards.
2. `bash ~/.claude/skills/auditing-builds-against-design/scripts/browser.sh serve-start <boards dir>` and `bash ~/.claude/skills/auditing-builds-against-design/scripts/browser.sh local-start`.
3. `node ~/.claude/skills/auditing-builds-against-design/scripts/capture.cjs --url http://127.0.0.1:8765/<Board>.dc.html --w <board w> --h 900 --out <file>`; look at every image.
4. Compare the page height with the board `h` in `canvas.json`. Clipped content = raise `h`.

## Traps
- Text and a hole in a flex box lose the space ("Yes62%"). Wrap them: `<span>Yes&nbsp;{{x}}</span>`.
- `backdrop-filter: blur()` on a modal scrim draws mirrored ghosts. Use `rgba(0,0,0,0.8)`.
- Badges in the title row squeeze long titles; put them in the meta line.
- Board frames in one row share a height; short frames show dark space. This is a board-layout quirk, not a design gap.
- A path error like `Expected moveto path command … "{{m.spark}}"` before hydration is harmless.

## Other design tools (Figma, images)
If the design file is not editable here, add the states as annotated screenshots next to the fix file and name them by label. Say in the fix file that the design file still needs these states.
