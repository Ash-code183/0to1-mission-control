# Ops crew skills

Six skills for daily work. They load in every Claude Code session on this machine.

| Skill | Use it when | Needs |
|---|---|---|
| `explaining-like-karpathy` | An agent explains or reports to you: plain text first, then a diagram, then an HTML page | nothing |
| `feedback-harness` | An agent is about to say "done": each claim needs evidence; open items go to `~/.claude/SESSION.md` | nothing |
| `dispatch-cursor` | You want a second opinion from a different model, or a non-Claude model | `cursor-agent` CLI, optional `CURSOR_API_KEY` |
| `llm-council` | A decision is hard to reverse: five advisors critique it independently | nothing |
| `brand-studio` | You need a brand from an idea (name, identity, landing page), or a brand audit | optional: `gh`, `netlify` CLI |
| `github` | Commits, branches, issues and pull requests with the `gh` CLI | `gh` |

Notes:
- `dispatch-cursor` is skipped when Cursor is not installed. The review pipeline still works.
- `brand-studio` writes to `~/brand-studio-output/`. Set `BRAND_STUDIO_OUT` to change it.
  It can create a GitHub repo and deploy a site. It asks before it does.
- `explaining-like-karpathy/cursor-rule.mdc` holds the same output rules for Cursor agents.
  Copy it into `.cursor/rules/` in a repo.
