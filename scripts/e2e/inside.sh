#!/usr/bin/env bash
# Runs INSIDE the clean container as a normal user. Installs 0to1 Mission Control from /src exactly as a
# new user would, then checks every feature end to end. Prints PASS/FAIL lines; exits 1 on any FAIL.
# Needs: /src (clean export of the repo), /opt/mc-engine/mc-engine-<os>-<arch>, /opt/claude/claude,
#        E2E_VENICE_KEY (a cheap daily key) for the real agent runs.
set -u
PORT=7821
H="$HOME/.0to1"
URL="http://127.0.0.1:$PORT"
PASS=0; FAIL=0; FAILS=()
pass() { PASS=$((PASS+1)); echo "PASS  $*"; }
fail() { FAIL=$((FAIL+1)); FAILS+=("$*"); echo "FAIL  $*"; }
check() { local name=$1; shift; if "$@" >/dev/null 2>&1; then pass "$name"; else fail "$name"; fi; }
section() { echo; echo "── $* ──"; }
ENGINE_BIN=$(ls /opt/mc-engine/mc-engine-linux-* | head -1)
SOCK="$H/engine/run/tmux.sock"
tm() { tmux -S "$SOCK" "$@"; }
pane() { tm capture-pane -p -t "$1" -S -200 2>/dev/null; }
wait_for() { local secs=$1; shift; for _ in $(seq 1 "$secs"); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }

section "machine"
echo "node $(node --version) · tmux $(tmux -V) · claude $(claude --version 2>/dev/null | head -1) · engine $("$ENGINE_BIN" --version 2>/dev/null)"

section "install + guided setup (non-interactive, as a server)"
export MC_NONINTERACTIVE=1 MC_PORT=$PORT MC_OWNER_NAME="E2E User" MC_TIMEZONE=UTC MC_MACHINE=server \
       MC_ENGINE_BIN="$ENGINE_BIN" MC_MODULES=default MC_LINK_CLAUDE=1 MC_REGISTER_MCP=0 MC_INSTALL_SERVICE=0
bash /src/install.sh --from /src --yes > /tmp/install.log 2>&1; rc=$?
[ $rc -eq 0 ] && pass "install.sh + setup exit 0" || { fail "install.sh + setup exit $rc"; tail -40 /tmp/install.log; }
check "0to1 on PATH" command -v 0to1
check "config has our port" grep -q "\"port\": $PORT" "$H/config.json"
check "secrets folder is 0700" test "$(stat -c %a "$H/secrets")" = 700
check "engine binary installed" test -x "$H/bin/mc-engine"
check "0to1 linked for agents" test -x "$H/bin/0to1"
check "claude shim installed" test -x "$H/bin/claude"
for pl in chat-keeper chat-rename jobs handoffs; do check "engine manifest lists plugin $pl" grep -q "id: $pl" "$H/engine/octomux.yml"; done # engine-internal
check "designer agent linked into ~/.claude/agents" test -L "$HOME/.claude/agents/designer.md"
check "playbook block added to ~/.claude/CLAUDE.md" grep -q "0to1" "$HOME/.claude/CLAUDE.md"
check "memory settings for chats written" test -f "$H/memory/settings-chat.json"
check "memory settings for tasks written" test -f "$H/memory/settings-task.json"
check "no setup output leaks the engine's upstream name" bash -c "! grep -qi 'octomux' /tmp/install.log" # engine-internal: brand-rule check
check "help text is on brand" bash -c "0to1 help | grep -q 'Mission Control' && ! 0to1 help | grep -qi octomux" # engine-internal: brand-rule check

section "keys + private proxy"
MC_NEW_KEY="$E2E_VENICE_KEY" 0to1 keys add --daily --no-restart > /tmp/keys.log 2>&1 && pass "keys add --daily (validated against provider)" || { fail "keys add --daily"; cat /tmp/keys.log; }
0to1 keys list > /tmp/keylist.log 2>&1 && pass "keys list" || fail "keys list"
check "keys list never prints the key" bash -c "! grep -qF \"$E2E_VENICE_KEY\" /tmp/keylist.log /tmp/keys.log"
timeout 400 0to1 private up > /tmp/proxy.log 2>&1 && pass "private proxy up (uvx)" || { fail "private proxy up"; tail -30 /tmp/proxy.log; }
check "private status healthy" bash -c "0to1 private status | grep -qiE 'up|healthy|running'"

section "private model, headless (no Claude account at all)"
mkdir -p /tmp/w && cd /tmp/w
priv_run() { timeout 240 0to1 private venice-glm-flash-uncensored -p "Reply with exactly the text E2E-PRIVATE-OK and nothing else." 2>>/tmp/priv.err; }
out=$(priv_run)
if echo "$out" | grep -q "E2E-PRIVATE-OK"; then pass "private headless run answers (first try)"
else
  echo "first try failed: $(echo "$out" | head -2)"; echo "----- proxy log (tail) -----"; tail -40 "$H"/private/proxy/*.log 2>/dev/null; echo "----------------------------"
  sleep 10; out=$(priv_run)
  echo "$out" | grep -q "E2E-PRIVATE-OK" && fail "private headless run failed on the FIRST request, retry worked (startup race)" || { fail "private headless run (got: $(echo "$out" | head -3))"; tail -15 /tmp/priv.err; echo "----- proxy log (tail) -----"; tail -60 "$H"/private/proxy/*.log 2>/dev/null; }
fi
0to1 private egress 200 > /tmp/egress.log 2>&1
check "egress log exists" test -s /tmp/egress.log
check "egress: no Anthropic host was allowed" bash -c "! grep -E 'ALLOW' /tmp/egress.log | grep -qiE 'anthropic|claude\.(ai|com)|statsig|sentry'"
cd "$HOME"

section "dashboard"
0to1 start > /tmp/start.log 2>&1 && pass "0to1 start" || { fail "0to1 start"; tail -30 /tmp/start.log; tail -30 "$H/logs/engine.log" 2>/dev/null; }
check "GET /api/health 200" curl -fsS "$URL/api/health"
check "UI title is Mission Control" bash -c "curl -fsS $URL/ | grep -qi '<title>Mission Control'"
models=$(curl -fsS "$URL/api/p/chat-rename/models/claude-code")
echo "$models" | grep -q 'private:venice-glm-flash-uncensored' && pass "model picker lists private models" || fail "model picker (got: ${models:0:200})"
check "handoffs plugin route" curl -fsS "$URL/api/p/handoffs/list"
roles=$(curl -fsS "$URL/api/agent-roles")
echo "$roles" | grep -q designer && pass "role menu has the design crew" || fail "role menu (got: ${roles:0:200})"
echo "$roles" | grep -q orchestrator && pass "role menu has orchestrator" || fail "role menu missing orchestrator"
check "engine CLI passes through on our port" 0to1 task list --json

section "dashboard chat on a private model (interactive agent in tmux)"
chat=$(curl -fsS -X POST "$URL/api/chats" -H 'content-type: application/json' -d '{"label":"e2e private chat","harness_id":"claude-code","model":"private:venice-glm-flash-uncensored"}')
cid=$(echo "$chat" | jq -r '.id // .chat.id // empty')
[ -n "$cid" ] && pass "chat created ($cid)" || fail "chat create (got: ${chat:0:200})"
sess=""; for _ in $(seq 1 30); do sess=$(tm list-sessions -F '#S' 2>/dev/null | grep -F "$cid" | head -1); [ -n "$sess" ] && break; sleep 1; done
[ -n "$sess" ] && pass "chat terminal started ($sess)" || fail "chat terminal not found"
if [ -n "$sess" ]; then
  wait_for 60 bash -c "tmux -S '$SOCK' capture-pane -p -t '$sess' | grep -qE '>|│'" || true
  sleep 5
  tm send-keys -t "$sess" "Reply with exactly the text E2E-CHAT-OK and nothing else." Enter
  if wait_for 150 bash -c "tmux -S '$SOCK' capture-pane -p -t '$sess' -S -200 | grep -v 'Reply with exactly' | grep -q 'E2E-CHAT-OK'"; then pass "private chat answers in the dashboard terminal"
  else fail "private chat did not answer"; echo "----- pane -----"; pane "$sess" | tail -40; echo "----------------"; fi
  if ls "$H/private/sticky.d" 2>/dev/null | grep -q .; then pass "chat folder pinned private (sticky)"
  else fail "chat folder pinned private (sticky)"; echo "sticky.d: $(ls -la "$H/private/sticky.d" 2>&1 | tail -n +2)"; echo "private dir: $(ls -la "$H/private" 2>&1 | tail -n +2)"; echo "claude processes:"; ps -eo args | grep -E '[c]laude|[0]to1.mjs private' | cut -c1-300; fi
fi

section "task on a provider model (worktree, worker prompt, memory hook)"
rm -rf /tmp/repo && mkdir -p /tmp/repo && cd /tmp/repo && git init -q && echo "# demo" > README.md && git add . && git commit -qm init && cd "$HOME"
PKEY_NAME=PRIVATE_PROXY_KEY
cat > "$H/providers.json" <<JSON
{ "version": 1, "providers": { "local": { "label": "Local proxy", "base_url": "http://127.0.0.1:4111",
  "key": "$PKEY_NAME", "auth": "token", "models": { "glm": "venice-glm-flash-uncensored" },
  "small_fast_model": "venice-glm-flash-uncensored" } } }
JSON
task=$(curl -fsS -X POST "$URL/api/tasks" -H 'content-type: application/json' -d '{"title":"e2e task","repo_path":"/tmp/repo","model":"local:glm","initial_prompt":"Create a file named E2E.txt in the current directory whose only content is E2E-TASK-OK. Use the Write tool. Then stop."}')
tid=$(echo "$task" | jq -r '.id // .task.id // empty')
[ -n "$tid" ] && pass "task created ($tid)" || fail "task create (got: ${task:0:300})"
if wait_for 240 bash -c "find '$H' /tmp/repo* -name E2E.txt 2>/dev/null | xargs -r grep -l E2E-TASK-OK | grep -q ."; then pass "task agent wrote its file in the worktree"
else
  fail "task agent did not finish"
  ts=$(tm list-sessions -F '#S' 2>/dev/null | grep -F "$tid" | head -1); [ -n "$ts" ] && { echo "----- task pane -----"; pane "$ts" | tail -40; echo "---------------------"; }
fi
check "task agent got the worker prompt" bash -c "ps -eo args | grep -F 'append-system-prompt' | grep -qi 'definition of done\\|done'"
# The engine passes its own --settings; the shim merges ours into a session-settings / merged file.
SFILES=$(ps -eo args | grep -F "$tid" -m0 >/dev/null; ps -eo args | grep -oE -- "--settings[= ][^ ]+" | sed -E 's/--settings[= ]//' | sort -u)
if [ -n "$SFILES" ] && echo "$SFILES" | xargs -r cat 2>/dev/null | grep -q 'session-start.mjs'; then pass "task agent got the memory settings (merged --settings has the memory hook)"
else fail "task agent got the memory settings"; echo "settings files seen: $SFILES"; ps -eo args | grep -E '[c]laude' | cut -c1-300; fi
check "session settings skip the bypass-mode warning" bash -c "echo \"$SFILES\" | xargs -r cat 2>/dev/null | grep -q skipDangerousModePermissionPrompt"
check "memory hook prints valid JSON" bash -c "node \"$H/app/modules/memory/hooks/session-start.mjs\" --kind chat --home \"$H\" </dev/null | jq -e '.hookSpecificOutput.hookEventName == \"SessionStart\"'"

section "handoffs, ops, memory, doctor, backup"
0to1 handoff new e2e-check --what "Test handoff" --why "e2e" --step "[server] echo hello" > /tmp/ho.log 2>&1 && pass "handoff new" || { fail "handoff new"; cat /tmp/ho.log; }
check "handoff visible through the dashboard API" bash -c "curl -fsS $URL/api/p/handoffs/list | grep -q e2e-check"
printf 'X=sk-ant-%s\n' "$(head -c 30 /dev/zero | tr '\0' a)" | 0to1 handoff new leak-test >/tmp/ho2.log 2>&1 && fail "handoff accepted a secret" || pass "handoff refuses secret-looking content"
0to1 ops check --json > /tmp/ops.json 2>/tmp/ops.err; jq -e . /tmp/ops.json >/dev/null && pass "ops check --json" || { fail "ops check"; head -20 /tmp/ops.err; }
jq -e '[.. | objects | select(.id? == "engine" or .id? == "engine-up")] | any(.ok == true)' /tmp/ops.json >/dev/null 2>&1 && pass "ops sees the dashboard up" || { fail "ops engine check"; jq -c '.[]? // .checks[]?' /tmp/ops.json 2>/dev/null | head -12; }
0to1 memory search e2e > /tmp/mem.log 2>&1 && pass "memory search runs" || { fail "memory search"; tail -5 /tmp/mem.log; }
0to1 doctor --json > /tmp/doctor.json 2>&1; echo "doctor failing checks: $(jq -r '[.. | objects | select(.ok? == false) | .name] | join(", ")' /tmp/doctor.json 2>/dev/null)"
0to1 backup > /tmp/backup.log 2>&1 && ls "$H/backups"/*.tar.gz >/dev/null 2>&1 && pass "backup written" || { fail "backup"; tail -5 /tmp/backup.log; }

section "stop"
0to1 stop > /tmp/stop.log 2>&1 && pass "0to1 stop" || fail "0to1 stop"
check "dashboard is down after stop" bash -c "! curl -fsS -m 3 $URL/api/health"
0to1 private down >/dev/null 2>&1 && pass "private proxy down" || fail "private proxy down"

echo; echo "RESULT: $PASS passed, $FAIL failed"
for f in "${FAILS[@]}"; do echo "  - $f"; done
[ $FAIL -eq 0 ]
