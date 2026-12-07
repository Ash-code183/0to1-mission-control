---
name: llm-council
description: Use when making a consequential or hard-to-reverse decision, reviewing a plan/design/idea/PRD, or any time a single model's agreeableness is a risk — convenes five adversarial advisor personas that critique independently, then synthesizes a verdict. Triggers — "run a council", "council review", "convene the council", "stress-test this decision", "get five opinions", "what would a council say", "/llm-council".
---

# LLM Council

## Overview

Single-model advice is sycophantic — Claude tends to agree with the user far more than a human would, which makes one-shot answers unreliable for decisions that matter. The council fixes this by running **five adversarial personas independently**, then synthesizing. Independence is the whole point: each persona must form its view **without seeing the others**, so disagreement surfaces instead of converging on a comfortable consensus.

**In Claude Code, run the personas as real parallel subagents** (true isolation) — not one model role-playing five voices in a single chat (that leaks and rubber-stamps). Single-chat is the fallback only when subagents aren't available.

**REQUIRED SUB-SKILL:** Use superpowers:dispatching-parallel-agents for the Stage-1 fan-out.

## When to use

- Consequential / hard-to-reverse decisions (architecture, hiring, spend, go/no-go, pivots).
- Reviewing a plan, design, PRD, strategy, or risky change before committing.
- Any time you catch yourself wanting a second opinion — or suspect you're being agreed with.

**When NOT to use:** trivial/reversible choices, pure factual lookups, or work already mid-execution. The council is for *deciding*, not for routine doing.

## The five personas

| Persona | Lens | Job |
|---|---|---|
| **Contrarian** | "Assume this fails." | Find the fatal flaw, the strongest failure mode, the best reason NOT to do it. Steelman the opposition. |
| **Assumption-Ripper** | "Is this even the right question?" | Name the load-bearing assumptions, mark which are unproven, reframe the problem. |
| **Expansionist** | "What's the 10× upside?" | Hidden opportunities, adjacent wins, the more ambitious version we're underselling. |
| **Outsider** | "Explain it to me like I'm from another field." | Naive, jargon-free, industry-agnostic questions. What's weird or unjustified that insiders stopped noticing? |
| **Executor** | "Monday morning." | The smallest viable first action, what's blocking, concrete next steps, logistics over theory. |

Each persona returns the **same four-part output**:
1. **Take** — 1–2 sentence verdict.
2. **Benefits / upside** — what's genuinely good here.
3. **Doubts / risks** — what worries them (their lens's strongest version).
4. **Questions** — what they'd need answered before committing.

## Workflow

### Stage 1 — Independent answers (parallel, blind)
Dispatch **five subagents in one message** (so they run concurrently and never see each other). Give each: the item under review + its persona block + the four-part output contract above. Tell each agent its final message **is** the data (raw, no preamble).

> For cognitive diversity, optionally run personas on a **mix of models** (e.g. Contrarian + Assumption-Ripper on opus, the rest on sonnet) via the agent `model` option.

### Stage 2 — Blind peer review (optional; `--full` mode)
Collate the five into an **anonymized** set (Advisor A–E, names stripped). Dispatch a second round where each advisor reviews the *others'* anonymized answers: "Judge ideas, not people — which arguments hold, which collapse, what did everyone miss?" Skip this in `--quick` mode.

### Stage 3 — Chairman synthesis
One synthesizer (the main thread, or a final subagent) reads all perspectives and produces the **output contract** below. The Chairman does NOT average — it weighs, resolves conflicts, and commits to a verdict.

## Output contract (what the council delivers)

```
## Council Verdict: <one-line decision: GO / NO-GO / REVISE-THEN-GO>

**Consensus** — where ≥3 advisors agreed.
**Tensions** — where advisors directly conflicted, and which side is stronger + why.
**Strongest objection** — the single most important risk (usually Contrarian / Assumption-Ripper).
**Best opportunity** — the upside worth chasing (Expansionist).
**Verdict** — the decision + the reasoning that survived all five lenses.
**Improvements to apply** — concrete changes that address the doubts (then apply them if actionable).
**Next steps** — Executor-grounded, smallest-first.
```

## Anti-sycophancy guardrails (the reason this skill exists)

- **If all five agree, that's a red flag, not a win.** State it, and have the Chairman probe one more level: what would have to be true for this to be wrong?
- **Never soften a persona to be agreeable.** The Contrarian's job is to find the kill-shot; a Contrarian that says "looks good" failed.
- **The Chairman must take a position.** "It depends" is not a verdict — name the decision and the conditions.

## Modes
- `--quick` (default): Stage 1 + Stage 3 (five independent takes → synthesis). ~6 agent calls.
- `--full`: adds Stage 2 blind peer review. ~11 agent calls. Use for high-stakes/irreversible calls.

## Cost note
This spends real tokens (5–11 subagents). It's for decisions that justify it — surface the rough cost before running on anything large, and prefer `--quick` unless the decision is irreversible.
