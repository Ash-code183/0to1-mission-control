# <App>: design audit fixes

WHAT: fixes from the design audit of <build URL> (<date>)
WHY: the build differs from the design. Every change, in priority order, with a check for each.
FROM: <session id>, <date>
DESIGN: ~/projects/<app>-design v<n> · link: <artifact URL> · frames: shots/<label>-<device>.png

**FOR A CODING AGENT.** Fix P0, then P1, then P2. Run each Check before you call an item done. Do not ship Part 3 until the owner confirms. Labels (R3, K2, P1…) are frames in the design: open `shots/<label>-<device>.png` or `design.html?only=<label>&device=phone`. Do not read design.html as text. Reply with the item IDs fixed and each Check's output.

## Audit <date>: <build URL or version>

### Part 1: message to the dev (copy and send)
<5–10 lines: what changed in the design, new frames, the P0 items in one line each, where questions go>

### Part 2: fixes
Tested <URL> on <date>: signed out and signed in, web 1440 and phone 390 × 844, <surfaces>.
Each item: **Now** = the build today (exact text, numbers, URL) · **Fix** = what to build · **Design** = frame labels · **Check** = how to prove it.

#### P0: money and trust
**H1. <short title>**
- Now: <screen, state, exact text and numbers, URL>
- Fix: <what to build, concrete>
- Design: <labels>
- Check: <test the agent can run, with the expected result>

#### P1: wrong or confusing
#### P2: polish

#### Keep: the build is better than the design here
- <item> (copied into the design as <label>)

#### Not tested (and what is needed to test it)
- <surface>: <why, e.g. needs a funded account>

#### QA checklist
- <one line per P0 item, phrased as a check>

### Part 3: owner must confirm (placeholders; do not ship until confirmed)
1. <value the auditor chose or could not know>
