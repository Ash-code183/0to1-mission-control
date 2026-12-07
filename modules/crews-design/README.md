# Design crew

Two agents and two skills. Together they take a product from an idea to a design file that a
developer (or a coding agent) can build without questions, and then check the build.

| Part | What it does |
|---|---|
| `designer` agent | Brand → flows → every screen and state, on web and phone → dev file |
| `design-reviewer` agent | Reviews a design file before the build. Audits a build against the design after it. Writes `FIXES.md` |
| `designing-handoff-ready-products` skill | The design method, the project template and the scripts |
| `auditing-builds-against-design` skill | The audit method, the checklist and the capture scripts |

```
idea ─► designer ─► design project (~/projects/<app>-design/) ─► developer builds
              ▲            │                                          │
              └── fixes ── design-reviewer ◄──── build URL ───────────┘
                              │
                              └─► FIXES.md (P0 first, each item with a Check)
```

Both agents show in the dashboard role menu.

## What it needs

- `python3`, `git`, `zip` and Node.js.
- `playwright-core` 1.64.1 and a Chromium build for screenshots:
  `npx -y playwright-core@1.64.1 --version` and `npx -y playwright@1.64.1 install chromium`.
- `0to1 doctor` checks all of these.

## Where files go

- Design projects: `~/projects/<app>-design/`. Set `DESIGN_HOME` to use another parent folder.
- Laptop copy: when `laptop.host` is set (bridge module), `handoff.sh` copies the bundle to
  `<laptop.handoffDir>/<app>-design/`. With no laptop, it prints the zip path.
- Signed-in captures: `browser.sh laptop-start` opens a headed browser on the laptop. With no
  laptop configured, it opens on the machine that runs Mission Control. The owner signs in.
  Agents never type passwords.

## Safety rules the agents follow

- They never click buy, sell, deposit, withdraw, send, post, delete or save on a live site.
- They never put a secret in a design file, a fix file or chat.
- They stop every browser, tunnel and server they started.
