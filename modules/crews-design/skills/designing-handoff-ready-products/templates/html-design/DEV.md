# __APP__: dev file

WHAT: <one line>
WHY: <one line>
FROM: designer, v<n>, YYYY-MM-DD
DESIGN: design.html v<n> (open in a browser) · link: <artifact URL> · states: states.json · images: shots/<label>-<device>.png

**FOR A CODING AGENT.** Read "Changed in v<n>" first, then only the areas you build. Each item names frame labels; open `shots/<label>-<device>.png` or `design.html?only=<label>&device=phone`. Do not read design.html as text. The frame wins over this file when they disagree; report the conflict. Run every Check. Do not ship Part 3 values (dashed amber chips in frames).

## Changed in v<n>
- <label>: <what changed> (items <IDs>)

## Part 1: message to the dev
<10–20 lines, areas in build order>

## Part 2: build list
### A · Global (tokens, components)
A1. <what to build>
    Frames: <labels> · Copy: "<exact text>" · Tokens: <names>
    Check: <command or test and the expected result>

### QA checklist
- <one line per P0 risk>

## Part 3: owner must confirm
1. <value the designer chose or could not know>: placeholder <x>
