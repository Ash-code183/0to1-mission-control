# Roles

This module holds the base prompt for task workers and explains how agent prompts are built.

## The four prompt layers

Every agent reads four layers. A later layer is more specific. It wins when two layers disagree.

```
1. Founder harness   <home>/playbook/CLAUDE.md, imported by ~/.claude/CLAUDE.md   (playbook module)
        ↓            scope, truthfulness gate, verification, session ledger, plain English
2. Rules             ~/.claude/rules/0to1-*.md                                     (playbook module)
        ↓            skill routing, house rules, design routing, laptop access
3. Role prompt       orchestrator, planner, reviewer (built into the engine)
        ↓            worker.md (this module), designer, design-reviewer, video crew (crew modules)
4. Task prompt       the goal brief for one task
```

| Layer | Who writes it | When it changes |
|---|---|---|
| Founder harness | You, once, from the playbook template | Rarely |
| Rules | You, from the playbook templates | When your tools or machines change |
| Role prompt | Mission Control | With a release |
| Task prompt | The planner, the orchestrator or you | Every task |

`worker.md` is the role prompt for task workers (coders). The model shim appends it to the system
prompt of every agent that runs inside a task. Chats and role agents do not get it.

## Planning default

1. You describe the work, or give a ticket.
2. The planner agent reads the code. It uses the `plan` skill.
3. The result is a **goal brief**: goal, acceptance criteria (each with the command that proves it),
   constraints and non-goals, pointers, risks, open questions with assumed defaults.
4. The orchestrator creates the task from the brief with `0to1 task create …`.

The planner cannot ask you questions. It records each open question with the default it assumed.

## Review default

```
task branch
   │
   ▼
reviewer agent ── starts 7 sub-reviewers in parallel ──► one verdict, findings by priority
   │
   ▼  (only when Cursor is configured)
second opinion from a different model      skill: dispatch-cursor (crews-ops module)
   │
   ▼  (only on risky diffs)
security review                            auth, secrets, payments, shell commands, network, file uploads
   │
   ▼
you merge
```

- The reviewer runs on every task. It does not edit code.
- The second opinion is skipped when `cursor-agent` is not installed.
- The security review runs only when the diff touches a risky area. It does not run on every diff.
- A UI task that was built from a design file also gets a design audit (crews-design module).

## Change the worker prompt

Edit `worker.md` in your install. To turn the module off, remove `roles` from the `modules.enabled` setting (`0to1 config get modules.enabled`).
An update of Mission Control replaces `worker.md`. Keep your own rules in the playbook layer.
