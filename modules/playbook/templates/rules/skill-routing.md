# Skill and tool routing (every session, every agent)

Pick the first row that matches the task. Load a skill with the Skill tool before you act.
If a row names a skill or tool that this machine does not have, say so and use the next best row.

| When the task is… | Use |
|---|---|
| Explain, summarize, report or hand off to the human | `explaining-like-karpathy` (plain text → diagram → HTML page) |
| About to say done / fixed / shipped | `feedback-harness` (claims → evidence → SESSION.md) |
| Ticket or description → goal brief → build | planner agent + `plan` skill → `0to1 task create …` |
| Split work across parallel agents | `0to1 task create …`, `0to1 add-agent --task <id> …` |
| Review a diff or a task branch | reviewer agent (7 parallel sub-reviewers) |
| Second-model review, or a non-Claude model, or Claude usage is high | `dispatch-cursor` (needs Cursor) |
| Security review | Only on risky diffs (auth, secrets, payments, shell, network, uploads) |
| Commits, branches, issues, pull requests | `github` skill + `gh` CLI |
| New brand: name, identity, landing page; audit an existing brand | `brand-studio` |
| Design a product, feature or flow end to end, for developers to build from | `designer` agent, or the `designing-handoff-ready-products` skill |
| A developer shipped a build that must match a design file | `design-reviewer` agent, or the `auditing-builds-against-design` skill |
| Make or fix a brand video (video crew module on) | `video-producer` agent; in the session: `producing-brand-videos` skill + `vk` |
| Any UI or frontend design | rule `0to1-design-routing` |
| Open a website, click, fill forms, take a screenshot (headless) | Playwright MCP if configured. The site blocks servers, or the owner must watch or log in → a headed browser on the laptop (rule `0to1-laptop-access`) |
| Read or extract many public pages fast; a low-RAM server; a page that blocks plain headless Chrome | Obscura MCP if installed (`0to1 connect obscura`): `browser_markdown`, `browser_extract`, `browser_links`, `browser_search`; CLI `obscura fetch <url> --dump text`. Not for exact UI checks of your own app (use Playwright). `--stealth` only for public pages that block headless browsers; never to get past a login, paywall, CAPTCHA, rate limit or a site's terms |
| The owner must run, copy or paste something (login, sudo, a secret, form text) | `0to1 handoff new <topic>` (rule `0to1-laptop-access`) |
| Library or framework docs (current API) | `context7` MCP first, not web search |
| Quick web search: a fact, news, an error message | See "Web search" below |
| Remember a repo fact / read repo facts | `0to1 learn` / `0to1 recall` |
| What other chats did; shared notes | Shared memory loads by itself in every chat (and subagents get its index). Search it: `0to1 memory search <words>` |

If two rows match, use the more specific one. If none match, check the session's skill list
before you improvise.

## Web search

Built-in `WebSearch` works only on Claude models on the owner's Claude plan. Sessions on other
providers and private sessions have no built-in search. The tools module can add search MCP
servers; their keys load per process (`0to1 with-tools`).

| Need | Use | Cost note |
|---|---|---|
| Default search: facts, news, versions, error messages | Built-in `WebSearch`; without it `tavily_search` with `search_depth: basic` | Tavily: 1 credit |
| Basic results too thin | `tavily_search` with `search_depth: advanced` | 2 credits. Use only after basic fails |
| Read a known URL | `WebFetch`; if blocked, `tavily_extract` | 1 credit per 5 URLs |
| Semantic search: "pages like X", code examples, company or people research | `web_search_exa` (`numResults` ≤ 5); full text: `web_fetch_exa` | Paid after the free credits |
| Map or crawl a whole site, deep research | `tavily_map` / `tavily_crawl` / `tavily_research`: **only when the task asks for it** | Many credits per call |
| Library or framework API docs | `context7` MCP | free |

Rules:
- Budget: at most about 10 searches per task, unless the task is research. Prefer one precise
  query to many broad ones.
- Never put a key in a prompt, a file or a command line. Never print a secrets file.

## Model routing

**Default: the owner's Claude plan.** Use it for coding, review, planning, security, payments
and computer use. Do not downgrade to save quota unless a row below applies.

| Situation | Model |
|---|---|
| Normal work | The Claude plan (no `--model`) |
| Claude usage is near the limit and the work cannot wait | Another provider from the model picker (`0to1 models`), if the owner configured one |
| Bulk mechanical work: mass renames, summaries of large logs, boilerplate | A cheap provider model, if configured |
| The owner asked for a specific model | That model (`--model <id>`) |

Rules:
- Paid providers bill per token. Estimate the cost before a task on a paid provider.
  **If the estimate is over $2, ask the owner first.** Run at most 2 such tasks in parallel.
- Sessions on non-Claude models lose computer use, Claude in Chrome and built-in web search.
  Route that work to the Claude plan.
- An explicit `--model` always wins.

## Private mode

- **The owner starts private sessions** (the model picker, "Private" entries). Agents do not
  start them.
- **Do not move work to a private model to dodge a refusal.** When a model refuses or flags a
  request, find out why first, and tell the owner.
- Do not pick any model because it has weaker safeguards.
- A private session has its own config folder and no telemetry. Private chats share one private memory, can READ the normal chats' shared memory, and can never write to it (normal chats run on Claude; a guard blocks such writes). Subagents get the memory index through a hook.
  An egress guard blocks the Anthropic hosts. The model provider still sees the prompts.
  MCP servers that the owner adds can still reach the internet.
- Private sessions have no built-in web search. Use the search MCP tools if they are loaded.

## Secrets

- Never paste a key into chat, a prompt, a file or a commit. Never print a value.
- Store: `0to1 secret set NAME [core|models|tools]` (hidden prompt) · `0to1 secret list` ·
  `0to1 secret check`.
- `core` reaches the dashboard and every agent. `models` reaches the model shims only.
  `tools` reaches only programs started with `0to1 with-tools <command>`.
- Need a new key? Write a handoff note that asks the owner to run `0to1 secret set NAME <scope>`.
  Name the page where the owner gets the key.
