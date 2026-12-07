# engine/ — the dashboard engine build

This folder is engine-internal. It is the only place (with `THIRD_PARTY_NOTICES.md`) that names the
upstream project.

## What the engine is

The engine is the dashboard server and its CLI: tasks, chats, tmux sessions, plugins, the web UI.
It is the open-source MIT project **octomux** (<https://github.com/ShreyPaharia/octomux>), credited
in `THIRD_PARTY_NOTICES.md`. Our product ships upstream at a pinned commit plus the patches in
`patches/`, compiled to one binary named `mc-engine`.

| File | Purpose |
|---|---|
| `UPSTREAM` | Upstream repo, pinned commit, our version string, pinned Bun version |
| `patches/NNNN-*.patch` | Our changes. `git am` applies them in order onto the pinned commit |
| `build.sh` | Clone, patch, install, build. Writes `dist/mc-engine-<os>-<arch>` + `.sha256` |
| `smoke-test.sh` | Runs the Linux binary in Docker and checks the product contract |
| `tools/white-label.py` | Regenerates patch 0006 after a rebase |
| `dist/` | Build output (git-ignored) |

## Build

```
engine/build.sh                      # this machine's target only
engine/build.sh --target all         # darwin-arm64, darwin-x64, linux-arm64, linux-x64 (CI)
engine/build.sh --target linux-x64   # one named target
engine/build.sh --test               # also run the upstream tests (CI or container only)
engine/smoke-test.sh                 # needs Docker; exit 0 = all checks pass
```

- Needs `git`, `node`, `npm`. The script installs the pinned Bun into `.build/tools` when the Bun
  on PATH has a different version. Set `BUN=/path/to/bun` to supply your own.
- The work tree is `.build/upstream` (git-ignored). The script resets it on every run, so the build
  is idempotent. It deletes `node_modules` after a good build. Use `--keep-deps` to keep them.
- `--no-fetch` forbids network use for git. `MC_UPSTREAM_MIRROR=/path/to/local/clone` clones from a
  local repo that holds the pinned commit.
- Dependencies install with `--ignore-scripts`. The upstream postinstall installs global tools and
  writes into `~/.claude`; the build needs none of that.
- Cross targets (`--target all`) download the Bun runtime for each target. They are not tested on
  the build machine. macOS binaries are not signed here; sign them in the release job.
- Two builds of the same inputs give different checksums. The build is not bit-reproducible yet.

### Safety

Never start the binary bare on a machine that already runs agents. The engine starts a tmux server
and, without the variables below, writes into the user's home. `smoke-test.sh` runs it only in a
container. The upstream tests also start tmux; run them in CI or in a container.

## How the engine finds its files (verified in the smoke test)

- **Root folder:** `OCTOMUX_DATA_DIR` (default `~/.octomux`). The engine does **not** read
  `OCTOMUX_HOME`. Below the root: `data/tasks.db`, `runtime/<version>/`, `logs/`, `run/tmux.sock`,
  `octomux.yml` (plugin manifest), `plugin-grants.json`, `plugin-load-report.json`.
- **Runtime:** on first start the binary unpacks its assets to `<root>/runtime/1.6.2-mc.1/` and
  writes `.complete` last. Roles are `runtime/<ver>/plugin/agents/*.md` (listed by
  `GET /api/agent-roles`). Skills are `runtime/<ver>/plugin/skills/*`. Agents get both through
  `--plugin-dir <root>/runtime/<ver>/plugin`; the Claude plugin name is `mc`.
- **Port and bind:** `OCTOMUX_PORT`, `OCTOMUX_BIND`. Start command: `mc-engine start --no-open
  --port <port>` (`--port` only sets the printed URL; `OCTOMUX_PORT` wins).
- **CLI to server:** every other subcommand is a client. It reads the server address from
  `OCTOMUX_URL` (default `http://localhost:7777`) or `--server-url`.
- **Plugins:** rows in `<root>/octomux.yml` (or `OCTOMUX_PLUGIN_MANIFEST`). A row is
  `{id, name: <npm name or absolute path>, version, grants: [...]}`. Routes mount at
  `/api/p/<id>/...`. New rows get their declared grants on first sight. Grants added later need
  `plugins approve <id>`.
- **Health:** `GET /api/health`.
- **`MC_ENGINE_SKIP_HOME_INSTALL=1`** (patch 0009): `start` writes nothing outside the root. Without
  it, `start` copies the bundled skills into `~/.claude/skills` (it replaces folders with the same
  names), copies a workflow script into `~/.claude/workflows`, writes a lazygit config, and links
  itself into `~/.local/bin` under the upstream name.

## Patches

| Patch | What it does |
|---|---|
| `0001-build-restore-client-deps…` | Restores the client dependencies that the upstream 1.6.2 release commit removed from `package.json`. The dashboard does not build without them. |
| `0002-feat-ui-Mission-Control-branding…` | "Mission Control" name, logo and page title in the UI. Chat rename. Chats tab on phones. |
| `0003-feat-per-chat-model-picker…` | Model picker in the composer. `POST /api/chats` accepts `model`. No event-log write for chat events that have no task id. |
| `0004-feat-ui-…retro-futurist-redesign…` | The Mission Control visual design and icon set. |
| `0005-role-prompts` | Orchestrator and planner prompts: call the CLI by name, detect the base branch, pass a goal brief (not step-by-step code), never block on questions, house rules for done and reports. |
| `0006-white-label` | Text a user or agent reads says "Mission Control". Command examples use `0to1 <subcommand>` with the same flags. The bundled Claude plugin is named `mc` (skills show as `mc:<skill>`). The orchestrator command gate accepts `0to1` as the CLI name. Matching test expectations. No identifier, env var, package name, tmux name, data path or API route changes. |
| `0007-version` | Version `1.6.2-mc.1`, so the runtime unpacks into its own `runtime/1.6.2-mc.1/`. |
| `0008-test-sidebar-classes` | Two upstream sidebar test assertions updated for the redesign in 0004. |
| `0009-optional-skip-home-install` | `MC_ENGINE_SKIP_HOME_INSTALL=1` keeps `start` inside the engine root. Unset = upstream behaviour. |
| `0010-claude-bin-override` | `MC_CLAUDE_BIN` (an absolute path) pins the `claude` program that agent terminals run. Unset = `claude` from PATH. |
| `0011-chat-resume` | `POST /api/chats` accepts `resume_session_id` (a uuid) with `cwd`. The chat launches with `--resume <id> --fork-session` after the normal command, so Claude loads the old history into the new session id and the original transcript is not changed. The response carries `resumed_from`. Used by `0to1 import --chats`. |

The patch files use a neutral author (`0to1 Mission Control`). Keep it that way: `scripts/scrub-check.sh`
checks this folder for personal data.

Names that stay upstream on purpose (changing them breaks compatibility): env vars, the manifest
file name, tmux session names, the MCP server name (tools `mcp__octomux__*`), data paths such as
`<repo>/.octomux/`, log line prefixes, browser storage keys.

## Rebase onto a new upstream tag

1. Set `UPSTREAM_TAG`, `UPSTREAM_COMMIT` (full SHA), `MC_ENGINE_VERSION` (`<tag>-mc.1`) and, if the
   upstream release uses a newer Bun, `BUN_VERSION` in `UPSTREAM`.
2. In a scratch clone (for example `.build/upstream`): check out the new commit on a branch and
   apply `0001`–`0005` with `git am -3`. Fix conflicts. Drop `0001` when upstream ships the client
   dependencies again.
3. Regenerate 0006. Do not rebase it by hand:
   `python3 engine/tools/white-label.py .build/upstream`, read `git diff`, commit.
   The tool stops when a hand edit no longer matches; update its `HAND` table then. Search the tree
   for the upstream name in new user-facing strings and add them.
4. Apply `0007` (edit the version), `0008`, `0009`.
5. Run the upstream tests in a container on the clean tag and on the patched tree. Fix test
   expectations that assert on rewritten strings (add the files to `TESTS` in the tool).
6. Export: `git format-patch <new-commit>..HEAD -o engine/patches`, keep the file names above, set
   `From:` to the neutral author, run `bash scripts/scrub-check.sh engine`.
7. `engine/build.sh && engine/smoke-test.sh`.
