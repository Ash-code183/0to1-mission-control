---
description: Design/UI workflow routing — which design skill or agent to use for which stage. Loads on demand when touching frontend files.
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/*.vue"
  - "**/*.svelte"
  - "**/*.css"
  - "**/*.scss"
  - "**/*.html"
  - "**/components/**"
---

# Design workflow routing

When the work has a UI or UX part, pick the skill that matches the *stage*.
Rows marked "if installed" name community skills that Mission Control does not ship.

- **End to end, for handoff** (brand → flows → every state → dev file): the `designer` agent, or
  the `designing-handoff-ready-products` skill in the session. It gets an independent check from
  `design-reviewer` (design-file mode) before handoff. The visual language comes from each
  product's brand, never from the last project.
  The output is always one git project, `~/projects/<app>-design/`: README.md (read first),
  HTML `src/` → `design.html` (never Read it whole), `states.json`, `shots/`, `DEV.md`,
  `FIXES.md`. A zip goes to outside developers.
- **No brand yet** (name, identity, logo, landing page): the `brand-studio` skill.
- **Someone else built it from our design** (outside developer, preview URL, "audit the build
  against our designs"): the `design-reviewer` agent, or the `auditing-builds-against-design`
  skill in the session. Output: new states in the design file and `FIXES.md` in the design
  project, which the developer's coding agent can execute.
- **Foundational decisions unclear** ("what are we deciding?"): decide the user need, the
  product strategy and the conceptual model *before* visual design. Use a layers-style
  skill if installed.
- **No design system yet**: a design-system skill if installed (output: `DESIGN.md`).
- **Ready to build**: a frontend-design skill if installed; otherwise build from `DEV.md`.
- **Built, needs polish**: a design-review or polish skill if installed, on the live site.

Rule of thumb: decide *what* before *how it looks*; design every state before you build;
audit the build against the design before you accept it.
