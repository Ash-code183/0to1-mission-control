# Ops

Ops checks that Mission Control is healthy. It tells you **once** when something breaks and
**once** when it is fixed. If a problem stays for 24 hours, it reminds you one time per day.

## What it checks

| Check | Problem when | Fix it shows |
|---|---|---|
| `engine` | The dashboard does not answer. Critical. | `0to1 start` |
| `service.<name>` | A module service is not running. | `0to1 restart` |
| `private.proxy` | Private mode is on and its proxy does not answer. | `0to1 private up` |
| `disk` | The disk is fuller than `ops.diskAlertPct` (85). Critical at 95. | a `du` command |
| `keys.empty` | Private mode has no key that works. | `0to1 keys add` |
| `keys.expiring` | A daily key expires within `ops.keyExpiryAlertHours` (3). | `0to1 keys add` |
| `keys.low` | A key has less than `ops.keyLowBalancePct` (20) percent left. | `0to1 keys add` |
| `runs.blocked` | A run from the last 24 hours is blocked and waits for you. | `0to1 open` |
| `runs.failed` | A scheduled job failed in the last 24 hours. | `0to1 open` |
| `backup` | The newest backup is older than 2 days. | `0to1 backup` |
| `counters` | A counters file in `state/` had no update for 24 hours. | `0to1 status` |

Checks for parts that you do not use (private mode, counters files) do not run.

## Commands

| Command | What it does |
|---|---|
| `0to1 ops check` | Runs every check once and prints a table. Exit code 1 when a check is bad. |
| `0to1 ops check --json` | The same as JSON. |
| `0to1 ops check --alert` | Also sends alerts for new problems. |
| `0to1 ops watch` | Checks on a timer and sends alerts. `0to1 start` runs this for you. |
| `0to1 ops test-alert` | Sends a test message to Telegram. `--handoff` also writes a test handoff. |

## Where alerts go

1. **Telegram**, when both of these are set:
   ```
   0to1 secret set TELEGRAM_BOT_TOKEN tools
   0to1 config set telegram.ownerId <your Telegram user id>
   ```
   Open your bot in Telegram and press **Start** one time. Then run `0to1 ops test-alert`.
2. **A handoff file**, always, for a critical problem. See `0to1 handoff list`. When the problem
   is fixed, ops marks that handoff done.
3. **The ops log**, always: `0to1 logs ops-watch`.

An alert is short and has the fix command:

```
Mission Control on my-server

CRITICAL: The dashboard at http://127.0.0.1:7777 does not answer.
Fix: 0to1 start
Steps: 0to1 handoff show 2026-01-31-ops-engine.txt
```

## Settings

| Key | Default | Meaning |
|---|---|---|
| `ops.healthIntervalSec` | 300 | Seconds between checks. Minimum 30. |
| `ops.diskAlertPct` | 85 | Disk alert limit in percent. |
| `ops.keyExpiryAlertHours` | 3 | Alert this many hours before a daily key expires. |
| `ops.keyLowBalancePct` | 20 | Alert when a key has less than this percent left. |
| `ops.backupMaxAgeDays` | 2 | Alert when the newest backup is older. |
| `ops.countersStaleHours` | 24 | Alert when a counters file is older. |

Change one with `0to1 config set <key> <value>`. The watcher reads the new value on its next pass.

Ops keeps its memory of sent alerts in `~/.0to1/state/alerts.json`. Delete that file to start
clean.

## Tests

```
node --test modules/ops/test/*.test.mjs
```

The tests use fake clocks, fake HTTP and a temporary home folder. They use no network.
