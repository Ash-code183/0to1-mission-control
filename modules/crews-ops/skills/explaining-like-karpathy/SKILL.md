---
name: explaining-like-karpathy
description: Use when explaining code, a system, a diff, a bug, research, or any concept to the human; when writing summaries, reports, READMEs, or handoff notes a person must understand; when the user says "explain", "plain English", "STE", "ASD-STE100", "diagram this", "make an HTML page", or "explainer video"; or when output is dense, jargon-heavy, or long sentences.
---

# Explaining Like Karpathy (ASD-STE100 · diagram · HTML · video)

## Overview
Karpathy (2 Oct 2026): we spend more time *understanding* LLM output than writing it. Four output modes help, from cheapest to richest:

| # | Mode | Default? |
|---|------|----------|
| 1 | Text **80% of the way to ASD-STE100** (aerospace Simplified Technical English) | **Always** for prose to the human |
| 2 | A **diagram** instead of (or beside) text | When the subject has 3+ parts, steps, or a flow |
| 3 | An **HTML page** (interactive, visual) | When the explanation is long, for other people, or needs interaction |
| 4 | A **bespoke explainer video** (3Blue1Brown style) | Only when the user asks |

All text inside modes 2–4 is also STE-80.

## Mode 1 — STE-80 rules (the "80%")
Apply these. They come from ASD-STE100 Issue 9 writing rules.
1. **Short sentences.** Procedures: max 20 words. Descriptions: max 25 words.
2. **One instruction per sentence.** Write procedures as numbered steps in the imperative ("Run the test.").
3. **Active voice.** Use passive only when you do not know who or what does the action.
4. **Simple verb forms:** imperative, simple present, simple past, future, infinitive. Avoid "-ing" verb forms and "would/could/should" chains.
5. **One word, one meaning.** Use the same term for the same thing every time. No synonyms for variety.
6. **Noun clusters: max 3 words.** "user session token cache invalidation" → "invalidation of the session-token cache".
7. **Keep articles** ("the", "a"). Do not write telegraph style.
8. **Paragraphs: one topic, max 6 sentences.** Put warnings and conditions *before* the step they apply to.
9. **Say the conclusion first**, then the reason.

**The 20% relaxed:** the STE approved dictionary (~900 words). Use normal technical words, code identifiers, and domain terms. If the user says "strict STE", also restrict to approved words.

### Guard rails (non-negotiable)
STE compression can delete facts (one measurement: loose STE lost ~8.5% of code facts, strict STE ~47%). So:
- **Keep every fact, number, name, and hedge** ("I believe", "not verified"). Shorter sentences, same content — split, do not cut.
- **Add no facts.**
- **Never rewrite code, commands, paths, identifiers, error text, or quotes.** STE applies to prose only.

## Mode 2 — Diagram
- Terminal: ASCII or a ```mermaid block. Artifact/HTML: inline SVG.
- Label every box and arrow with real names (files, services), never "Step 1".
- One diagram per idea. Add a 1–3 sentence STE caption.

## Mode 3 — HTML page
- In Claude Code with the Artifact tool: publish an artifact (load `artifact-design` first). Else write a single self-contained `.html` file and give the path.
- Structure: verdict/summary at top → diagram → sections → details collapsed.

## Mode 4 — Explainer video (on request only)
- Karpathy's prompt: *"Create a 3b1b style video explainer on X."* Use **Manim** (`pip install manim`, needs `ffmpeg`).
- Narration: default to **free local TTS** (macOS `say -o out.aiff`, or Piper). Use ElevenLabs **only** if the user gives a key and approves the cost.
- Script the narration in STE-80 first, then animate each sentence.

## Quick self-check before sending prose
- [ ] Longest sentence ≤ 25 words?
- [ ] Each procedure step = one action?
- [ ] Same term used for same thing throughout?
- [ ] Every fact and hedge from the draft still present?
- [ ] Code/commands untouched?
- [ ] 3+ moving parts → did I add a diagram?

## Common mistakes
| Mistake | Fix |
|---|---|
| Shortening by dropping facts | Split sentences; keep content |
| Removing hedges to sound "simple" | Keep "I believe / not verified" |
| Rewriting a quoted error message | Quote it verbatim |
| "ABOUT 10 minutes" for approximately | STE approves APPROXIMATELY; ABOUT means "concerning" |
| "TEST the software" as a verb | STE approves TEST as a noun: "Do a test of…" (relaxed in 80% mode) |
| Video when not asked | Video is opt-in only |
