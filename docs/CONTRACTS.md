# Build contracts (for everyone writing code in this repo)

Product: **0to1 Mission Control** by 0to1.space. Users run it on their own laptop (macOS) or server
(Linux) with their own Claude account and their own keys. CLI name: `0to1`.

## 1. Brand rule
- User-facing text (docs, CLI output, UI strings, skill and agent text, README) never names the
  dashboard engine's upstream project. Call it "the engine" or "Mission Control".
- Engine-internal names are allowed only where the engine requires them: `engine/` (build + patches),
  `cli/lib/engine.mjs`, and plugin code that must read engine env vars. Mark each such line with the
  comment `engine-internal`. `THIRD_PARTY_NOTICES.md` credits upstream (MIT requires it).
- No personal data: no owner names, hostnames, Tailscale IPs, Telegram IDs, `/home/<user>` paths,
  venture names. `scripts/scrub-check.sh` enforces this in CI.

## 2. Install layout
```
<app>/   (this repo; env MC_APP)            <home>/  (default ~/.0to1; env MC_HOME)
  cli/bin/0to1.mjs   CLI entry                config.json          non-secret settings (cli/lib/config.mjs DEFAULTS)
  cli/lib/*          shared libs (below)      secrets/{core,models,tools}.env  0600, names via `0to1 secret list`
  cli/commands/*     built-in commands        engine/              engine home (data, runtime, plugins, logs)
  modules/<id>/      one folder per module    engine/octomux.yml   engine plugin manifest (written by setup) engine-internal
  engine/            build + patches          bin/                 mc-engine binary + model shims (first on PATH)
  docs/  scripts/                             handoffs/  memory/  private/  backups/  logs/  run/  state/
```
Engine env (set by `cli/lib/engine.mjs` `engineEnv()`): `MC_HOME`, `MC_APP`, core secrets, `PATH=<home>/bin:…`
plus the engine-internal root/port/bind variables. The engine's state root is `<home>/engine`
(DB `engine/data/tasks.db`, plugin manifest `paths().engineManifest`, runtime `engine/runtime/<ver>/`, tmux socket
`engine/run/tmux.sock` — `paths().engineTmuxSocket`). Roles from enabled modules go into
`engine/runtime/<ver>/plugin/agents/`. Module manifests may also declare `"homeRoles"` (globs relative to
`<home>`, e.g. the video crew cloned into `<home>/crews/video`).

## 3. Shared libs — use these, don't re-implement
| File | Exports |
|---|---|
| `cli/lib/paths.mjs` | `APP_DIR`, `paths(home?)` → `{root, config, secretsDir, engineHome, engineManifest, bin, handoffs, memory, private, backups, logs, run, state}`, `expandHome`, `ENGINE_BIN` |
| `cli/lib/config.mjs` | `DEFAULTS`, `loadConfig(p)`, `saveConfig(cfg,p)`, `getKey`, `setKey`, `parseValue` |
| `cli/lib/secrets.mjs` | `SCOPES`, `setSecret(scope,name,value,p)`, `getSecret`, `hasSecret`, `listSecrets` (names only), `removeSecret`, `envFor(scopes,p)`, `scopeFile`, `mask`, `parseEnv` |
| `cli/lib/manifest.mjs` | `loadModules()`, `enabledModules(cfg)`, `declaredSecrets(mods)`, `importModuleFile(m, rel)` |
| `cli/lib/engine.mjs` | `engineBinary`, `engineEnv`, `engineUrl`, `runEngine(args)`, `spawnEngine`, `engineGet(route)` |
| `cli/lib/ctx.mjs` | `makeCtx({home})` → `ctx` (below) |
| `cli/lib/prompt.mjs` | `ask(label,{default,env,secret,required,choices,validate})`, `confirm`, `isInteractive` (`MC_NONINTERACTIVE=1` → defaults/env) |
| `cli/lib/log.mjs` | `log.{info,ok,warn,err,step,dim}`, `color` |
| `cli/lib/fsutil.mjs` | `ensureDir`, `writeAtomic(file,data,mode)`, `readJson`, `writeJson`, `exists` |

`ctx` = `{ app, paths, platform, config, get(k), set(k,v), reloadConfig(), secrets:{set,get,has,list,remove,envFor,file,mask}, ask, confirm, isInteractive, log, color, engine:{binary,env,url,run,get}, sh(cmd,args,opts)→{code,stdout,stderr}, which(bin) }`

## 4. Module manifest: `modules/<id>/module.json`
```json
{
  "id": "handoffs",                    // [a-z][a-z0-9-]*
  "title": "Handoffs",
  "description": "One line a user understands.",
  "default": true,                     // on in a fresh setup
  "required": false,                   // true = always on (core only)
  "order": 30,                         // setup order, lower first
  "requires": {
    "bins": [{"name": "tmux", "help": "brew install tmux / apt install tmux"}],
    "secrets": [{"name": "TELEGRAM_BOT_TOKEN", "scope": "tools", "required": true,
                 "help": "Create a bot with @BotFather", "url": "https://t.me/BotFather"}],
    "modules": ["core"]
  },
  "config": [{"key": "telegram.ownerId", "label": "Your Telegram user ID", "required": true, "help": "…"}],
  "commands": ["cli.mjs"],             // each default-exports a command (section 5)
  "plugins": [{"id": "handoffs", "path": "plugin", "version": "1.0.0", "grants": ["http.route", "ui.panel"]}],
  "claude": {"agents": ["agents/*.md"], "skills": ["skills/*"], "rules": ["rules/*.md"]},
  "roles": ["agents/designer.md"],     // shown in the dashboard role menu
  "services": [{"name": "telegram", "exec": ["node", "dist/main.js"], "cwd": ".", "envScopes": ["tools"]}],
  "setup": "setup.mjs",                // export async function setup(ctx) — idempotent; ask only what's missing
  "doctor": "doctor.mjs"               // export async function doctor(ctx) → [{name, ok, detail, fix}]
}
```
Paths inside a manifest are relative to the module folder.

## 5. Command modules
```js
export default {
  name: 'handoff',                        // `0to1 handoff …`
  summary: 'Write and list notes for the human',
  usage: '0to1 handoff new <topic> | list | done <file>',
  async run(argv, ctx) { /* argv excludes the command name; return exit code (0 = ok) */ },
};
```
Built-in commands live in `cli/commands/*.mjs` with the same shape. Unknown commands pass through to
the engine binary (e.g. `0to1 task list`).

## 6. Engine plugins
- ESM `index.mjs` exporting `async function apply(ctx)`; `package.json` with `"type":"module"`.
- Plugin ctx: `ctx.http.route(method, path, handler)` (served under `/api/p/<plugin-id>/…`),
  `ctx.ui.panel`, `ctx.workflows.register`, `ctx.records.define/query/write`, `ctx.effect`, `ctx.logger`.
  Copy patterns from the existing plugins you are given; do not invent APIs.
- Plugins find our app with `process.env.MC_APP` and our home with `process.env.MC_HOME`.

## 7. Cross-module interfaces
| Provider | Export | Used by |
|---|---|---|
| router | `modules/router/lib/providers.mjs` `loadProviders(ctx)` → `[{id:'mesh:flash', label, provider}]` | core model-catalog plugin |
| private | `modules/private/lib/models.mjs` `privateModels(ctx)` → `[{id:'private:glm', label}]` | model catalog |
| private | `modules/private/lib/pools.mjs` `poolStatus(ctx)` → `[{provider, slot, hint, expiresAt, balance, unit, lowPct}]` (async) | ops alerts |
| memory | writes `<home>/memory/settings-chat.json` and `settings-task.json` (Claude `--settings` files) | router shim adds `--settings <file>` (merging if one is already passed) |
| roles | `modules/roles/worker.md` | router shim appends it (`--append-system-prompt`) when `OCTOMUX_TASK_ID` (engine-internal) is set |
| telegram | secrets `TELEGRAM_BOT_TOKEN`, config `telegram.ownerId`, `telegram.groupId` | ops alerts send through the Bot API |
| handoffs | files in `<home>/handoffs/YYYY-MM-DD-<topic>.txt`; done files move to `handoffs/done/` | bridge laptop sync, ops alerts |

## 8. Tests and safety
- `node --test` only, no extra test deps. Tests use `MC_HOME=$(mktemp -d)` and, when they touch
  `~/.claude`, `HOME=$(mktemp -d)`. No network in unit tests.
- Never read, print or copy secret values from the build machine. Never touch an existing
  `~/.claude`, an existing engine install, running services or docker containers on the build machine.
- Node ≥ 22.13, ESM, no runtime npm dependencies in `cli/` (modules may have their own package.json
  when they truly need one, e.g. the Telegram client).
- Writing style for user-facing text: short active sentences, one action per step (ASD-STE100-ish).
