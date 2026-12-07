# Core dashboard plugins

These three plugins load inside the dashboard. `0to1 setup` installs them. You do not start them
yourself.

## chat-keeper

After a reboot, the terminal sessions of your chats are gone. chat-keeper looks at the chat list
when the dashboard starts, and again every 5 minutes. For each running Claude chat that has no
terminal session, it makes the session again and resumes the same conversation.

- It needs no permission grant.
- A chat that you closed stays closed.
- A chat that was started with a special model comes back on the default model. The dashboard
  does not store the model of a chat.

## model-catalog

model-catalog fills the model menu of the chat composer. It also lets you rename a chat.

For Claude chats the menu shows:

1. `Auto`, `Opus`, `Sonnet`, `Haiku`, `Fable`.
2. The models of your own providers (`0to1 providers list`), when the router module is on.
3. Your private models, when private mode is on.

For Cursor chats the menu shows what `cursor-agent --list-models` prints. The list is cached for
10 minutes.

The dashboard calls this plugin by the id `chat-rename`. That id must not change.

| Route | Result |
|---|---|
| `GET /api/p/chat-rename/models/<harness>` | `{ "harness": "...", "models": [{ "id": "...", "label": "..." }] }` |
| `PATCH /api/p/chat-rename/chats/<id>` with `{ "label": "..." }` | `{ "id": "...", "label": "..." }` |

Grant: `http.route`.

## jobs

jobs adds the schedule type **Job: run a repo script**. A schedule of this type runs a script
from its own folder on a timer. It starts no agent.

- The script must be an executable file inside the schedule's folder. Paths with `..`, absolute
  paths and links that leave the folder are refused.
- Arguments are plain words (letters, digits, `.`, `_`, `=`, `-`), 8 at most. No shell runs.
- The script gets a small environment: `PATH`, `HOME`, `USER`, `LANG`, `LC_ALL`, `TZ`, and
  `JOB_RUN_ID`, `JOB_SCHEDULE_ID`, `JOB_TIMEOUT_MS`, `JOB_TRIGGER`. It does not get the
  dashboard's keys. A script that needs keys can call `0to1 with-tools <command>`.
- When the timeout passes, the job gets SIGTERM. After 60 more seconds it gets SIGKILL.
- One run per schedule at a time. A second start is recorded as `blocked`.
- If the dashboard was down at the due time (up to 24 hours ago), the job runs one time after the
  start. Turn this off with `catchUp: false`.
- Output goes to `<folder>/data/logs/jobs-<run id>.log`. Secret-shaped text is masked in the run
  history and in `GET /api/p/jobs/log/<run id>?lines=200`.
- The script can write a result file (default `data/last-run.json`):
  `{"outcome": "done" | "blocked" | "failed", "summary": "one line"}`. The run card shows it.

Grants: `workflows.register`, `records.define`, `records.write`, `ui.panel`, `http.route`.

## Tests

```
node --test modules/core/plugins/*/test/*.test.mjs
```
