# Model router

Pick a model for each chat or task. The router is a small program named `claude` that sits first on the
PATH of every agent Mission Control starts. It looks at `--model` and sends the session to the right place.

| You pass | What runs |
|---|---|
| no `--model` | Claude Code with your own Claude account. Nothing changes. |
| `--model opus` (any Claude model name) | The same. The name goes to Claude Code as it is. |
| `--model <provider>:<alias>` | Claude Code against that provider's API, with that provider's key. |
| `--model private:<name>` | A private session (`0to1 private <name>`). See the private module. |

## Commands

```
0to1 models [--json]                 list every model the picker shows
0to1 providers list                  list providers and their models
0to1 providers add <id> --base-url <url> --model <alias>=<model-id> [--model …]
                                     [--small-fast <model-id>] [--key-name <NAME>] [--auth token|api-key]
                                     [--context <tokens>] [--label <text>] [--passthrough] [--no-key]
0to1 providers rm <id> [--keep-key]  remove a provider (and its key)
```

`providers add` asks for the API key with hidden input. It stores the key in the `models` secret scope.
Without a terminal, it reads the key from the environment variable with the secret's name
(for example `OPENROUTER_API_KEY`). Run `add` again for the same id to add aliases or change values.

Example:

```
0to1 providers add openrouter --base-url https://openrouter.ai/api \
  --model deepseek=deepseek/deepseek-chat --small-fast deepseek/deepseek-chat
claude --model openrouter:deepseek
```

## providers.json

File: `<home>/providers.json` (default `~/.0to1/providers.json`). You can edit it by hand.
A full example is in `providers.example.json`. Model ids in the example are samples: use the ids from
your provider's model list.

```json
{
  "version": 1,
  "providers": {
    "<id>": {
      "label": "Shown in the picker (optional)",
      "base_url": "https://… (Anthropic-compatible API root, no /v1)",
      "key": "SECRET_NAME",
      "auth": "token",
      "models": {
        "<alias>": "<model id at the provider>",
        "<alias>": {"model": "<model id>", "label": "Picker text", "context": 262144}
      },
      "small_fast_model": "<model id for background helper calls>",
      "context": 1000000,
      "passthrough": false
    }
  }
}
```

| Field | Required | Meaning |
|---|---|---|
| `<id>` | yes | Provider name: `a-z`, `0-9`, `-`. `private` is reserved. |
| `base_url` | yes | Root of an Anthropic-compatible API (the provider must accept the Anthropic Messages format). |
| `key` | yes | Name of the secret that holds the API key. The value is in the secret store, never in this file. |
| `auth` | no | `token` (default): the key is sent as a bearer token. `api-key`: it is sent as an `x-api-key` header. |
| `models` | yes | Alias → model id. An alias can also be an object with `model`, `label` and `context`. |
| `small_fast_model` | no | Model for cheap background calls. Default: the chosen model. |
| `context` | no | Context window in tokens for models that are not Claude. Without it, Claude Code uses its default. |
| `passthrough` | no | `true`: any model id works after the colon, not only aliases. Ids with a `/` always work. |

## What the router does for a provider model

1. It removes your Claude account token and any Anthropic API key from that one process.
2. It sets the provider's base URL, key and model for that process only.
3. It writes one line to `<home>/logs/model-usage.log`: time, model, folder. It never logs prompt text.

An unknown alias or a missing key stops the launch with an error. The router never falls back to your
Claude account when you asked for another model.

## Private folders stay private

After a folder ran a private model once, every later session in that folder is private too, also when
`--model` is missing or names another model. The pin is a file in `<home>/private/sticky.d`.
Remove it with `0to1 private unpin [folder]`.

## Sessions the engine starts

- Chat memory: when `<home>/memory/settings-chat.json` exists and the session runs in a chat folder,
  the router adds `--settings <file>`. For a task it adds `settings-task.json`.
  If the session already has `--settings`, the router merges both. The session's own values win;
  hooks from both files run.
- Worker prompt: for a task, the router appends `modules/roles/worker.md` to the system prompt.

## Setup

`0to1 setup` copies `claude` and `cursor-agent` into `<home>/bin` and records the app folder in
`<home>/bin/.mc-app`. It is safe to run again. `0to1 doctor` checks the shims, the real `claude` program
and each provider's key.

The `cursor-agent` shim copies a shared rule file (`<home>/cursor-rule.mdc`, or one shipped by a module)
into the workspace, adds `--trust --approve-mcps` when a workspace is given, and logs the error output of
print-mode runs to `<home>/logs/cursor-agent.log`.
