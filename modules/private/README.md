# Private mode

Run chats on private models with your own key. A private session sends nothing to your Claude account
and nothing to Anthropic.

```
Claude Code ──► local proxy (127.0.0.1) ──► private provider
     │                key chain: daily keys → paid key
     └─ all other HTTPS ──► network guard ──► blocks Anthropic / telemetry hosts, logs each host
```

## Quick start

```
0to1 keys add              paste your paid key (input hidden)
0to1 keys add --daily      optional: add a daily key; daily keys are spent first
0to1 private up            start the local proxy (docker, or uv when docker is not there)
0to1 private               pick a model and start a private chat
```

In the dashboard, pick a model that starts with `Private:`. That folder then stays private.

## Commands

```
0to1 private [model] [claude args…]   start a private session (menu when no model is given)
0to1 private models                   list private models
0to1 private up | down | status       start, stop or check the local proxy
0to1 private egress [lines]           show the last lines of the network guard log
0to1 private unpin [folder]           let a folder leave private mode

0to1 keys add [--daily] [--provider venice] [--no-restart]
0to1 keys list                        show the pool (no network call)
0to1 keys balance                     balance per key
0to1 keys usage                       tokens and cost per key and per model
0to1 keys prune [--no-restart]        remove expired or empty daily keys
```

Without a terminal, `keys add` reads the key from the `MC_NEW_KEY` environment variable.

## Models

| Name | Short name | Notes |
|---|---|---|
| `venice-glm-flash-uncensored` | `glm` | Default. Vision, tools, reasoning. $0.165 in / $0.55 out per 1M tokens. |
| `venice-qwen` | `qwen` | Strongest coder. No vision. $0.63 in / $3.75 out per 1M tokens. |
| `venice-deepseek-flash` | `deepseek` | Vision. Cheapest cached input. $0.33 in / $1.32 out per 1M tokens. |

Old model names still work: they map to a live model. Add your own models or aliases in
`<home>/private/models.json`:

```json
{"models": {"mine": {"upstream": "openai/<model id>", "label": "My model", "cin": 0.2, "cout": 0.8, "ccin": 0.02}},
 "aliases": {"old-name": "mine"}}
```

## Key pool

- Keys form an ordered chain: daily keys in the order you added them, then the paid key.
- A daily key expires at 00:00 UTC (or earlier, when the provider says so). Expired keys leave the chain.
- When a key is empty or fails, the proxy uses the next key. A chat does not break.
- `keys prune` removes a key only on a clear signal: expired, denied or zero balance.
  A failed balance check never removes a key.
- Key values are in the secret store (`<home>/secrets/models.env`, mode 0600). The proxy config names
  keys as `os.environ/NAME` only.

## Your own endpoint

```
0to1 config set private.provider openai-compatible
0to1 config set private.endpoint http://127.0.0.1:8000/v1
0to1 config set private.defaultModel <model id at your endpoint>
0to1 keys add          only when your endpoint needs a key
0to1 private up
```

## Privacy layers

1. **Credentials.** The launcher removes every key, token and secret, and every `ANTHROPIC_*`, `CLAUDE_*`
   and `AWS_*` variable. The session gets one credential: the access key of the local proxy.
2. **Separate config.** Private sessions use `<home>/private/claude`. They have no account login, no
   hooks and no global instructions. Transcripts stay in that folder. Memory goes to
   `<home>/private/memory` and never mixes with normal chats. Telemetry, error reports and updates are off.
3. **Network guard.** All HTTPS from the session goes through a local guard. It blocks Anthropic, Claude,
   Statsig, Sentry and Datadog hosts and writes each host to `<home>/private/egress.log`.
   The session does not start when the guard cannot start.
4. **Tools.** Only the MCP servers from Mission Control's tools module load. A server that needs a key
   starts through `0to1 with-tools`, so the session itself holds no key. These tools are off:
   WebSearch, SendMessage, ListAgents, Workflow, CronCreate, CronDelete, CronList, ScheduleWakeup, RemoteTrigger.
5. **Usage log.** `<home>/private/usage.jsonl` holds time, model, key slot, token counts and cost.
   It holds no prompt or answer text.

Subagents work in private mode. Each one runs on the same private model through the same proxy.

## Settings (`0to1 config set …`)

| Key | Default | Meaning |
|---|---|---|
| `private.provider` | `venice` | `venice` or `openai-compatible` |
| `private.endpoint` | | Base URL for `openai-compatible` |
| `private.defaultModel` | provider default | Model used when you name none |
| `private.port` | `4111` | Local port of the proxy |
| `private.runner` | auto | `docker` or `uvx` |
| `private.proxyImage` | `ghcr.io/berriai/litellm:main-stable` | Docker image of the proxy |
| `private.litellmVersion` | `1.112.2` | Proxy version for the `uvx` runner |
| `private.skillsExclude` | `[]` | Skill names to keep out of private sessions |

Other files you can add: `<home>/private/context.txt` (your own context text for private sessions) and
`<home>/private/mcp.servers.json` (MCP servers, used when the tools module is off).
Set `MC_PRIVATE_LEAN=1` to start with built-in tools only: no MCP servers, no skills, smallest prompt.

## Notes

- With the `uvx` runner the proxy does not start again after a reboot. Run `0to1 private up`.
- `0to1 doctor` checks python3, the proxy runner, your keys and the proxy.
