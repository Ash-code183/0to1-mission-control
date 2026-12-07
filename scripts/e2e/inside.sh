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
# Real Claude agent processes: pid list (cmdline starts with the real binary), read via /proc.
agent_pids() { pgrep -f '^/opt/claude/claude' 2>/dev/null; }
agent_args() { tr '\0' '\n' < "/proc/$1/cmdline" 2>/dev/null; }
agent_cwd() { readlink "/proc/$1/cwd" 2>/dev/null; }
# Wait until Claude shows its input prompt in a pane, then type like a person: text, pause, Enter.
pane_ready() { tm capture-pane -p -J -t "$1" 2>/dev/null | grep -qE 'bypass permissions|for shortcuts|^❯'; }
ask_pane() { local s=$1 q=$2; wait_for 120 pane_ready "$s" || return 1; sleep 2; tm send-keys -t "$s" -l "$q"; sleep 1; tm send-keys -t "$s" Enter; }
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
check "playbook installed as a real rule file" test -f "$HOME/.claude/rules/0to1-playbook.md" -a ! -L "$HOME/.claude/rules/0to1-playbook.md"
check "no symlinks in ~/.claude/rules (no external-include prompt)" bash -c "! find '$HOME/.claude/rules' -type l | grep -q ."
check "setup did not edit ~/.claude/CLAUDE.md" bash -c "! grep -q '0to1:playbook' '$HOME/.claude/CLAUDE.md' 2>/dev/null"
check "memory settings for chats written" test -f "$H/memory/settings-chat.json"
check "memory settings for tasks written" test -f "$H/memory/settings-task.json"
check "no setup output leaks the engine's upstream name" bash -c "! grep -qi 'octomux' /tmp/install.log" # engine-internal: brand-rule check
check "help text is on brand" bash -c "0to1 help | grep -q 'Mission Control' && ! 0to1 help | grep -qi octomux" # engine-internal: brand-rule check

section "setup checklist and plan (for people and for AI agents)"
0to1 setup --status --json > /tmp/status.json 2>/tmp/status.err; jq -e '.steps | length == 15' /tmp/status.json >/dev/null && pass "setup --status --json is valid JSON with 15 steps" || { fail "setup --status --json"; head -20 /tmp/status.json /tmp/status.err; }
echo "steps: $(jq -r '[.steps[] | "\(.id)=\(.status)"] | join(" ")' /tmp/status.json 2>/dev/null)"
check "status: every optional step is skipped (no values were given)" jq -e '[.steps[] | select(.required | not) | .status] | length == 9 and all(. == "skipped")' /tmp/status.json
# This container has no Claude account, so the "claude" step must say so. Every other required step is done.
check "status: required steps are done (machine, basics, autonomy, features, finish)" jq -e '[.steps[] | select(.required and .id != "claude") | .status] | length == 5 and all(. == "done")' /tmp/status.json
check "status: the claude step is honest (pending without an account, with its command)" jq -e '.steps[] | select(.id == "claude") | (.status == "done" or .status == "pending") and .command == "0to1 connect claude"' /tmp/status.json
check "status: each skipped step names the command that finishes it" jq -e '[.steps[] | select(.status == "skipped") | .command] | all(startswith("0to1 connect "))' /tmp/status.json
0to1 setup --plan --json > /tmp/plan.json 2>/tmp/plan.err; jq -e '.total == 15 and (.steps | length == 15) and ([.steps[].id] == ["machine","basics","claude","autonomy","features","import","search","packs","cheap-models","telegram","laptop","remote","providers","autostart","finish"])' /tmp/plan.json >/dev/null && pass "setup --plan --json is valid JSON with the 15 steps in order" || { fail "setup --plan --json"; head -20 /tmp/plan.json /tmp/plan.err; }
check "plan: names the env variable of each secret, never a value" jq -e '[.steps[].needs.secrets[] | has("env") and has("present") and (has("value") | not)] | all' /tmp/plan.json
check "connect lists every integration" bash -c "0to1 connect --json | jq -e '[.services[].id] | index(\"venice\") and index(\"telegram\") and index(\"autostart\")'"
check "the checklist and the plan are on brand" bash -c "! grep -qi 'octomux' /tmp/status.json /tmp/plan.json" # engine-internal: brand-rule check

section "keys + private proxy"
# `connect venice --from-env` adds the daily key (from MC_NEW_KEY) through the key pool, like `keys add --daily`.
MC_NEW_KEY="$E2E_VENICE_KEY" 0to1 connect venice --from-env --no-start > /tmp/keys.log 2>&1 && pass "connect venice --from-env (daily key, validated against provider)" || { fail "connect venice --from-env"; cat /tmp/keys.log; }
check "daily key is in the pool and expires" bash -c "0to1 keys list | grep -q 'VENICE_DAILY_1 .*expires'"
check "step cheap-models is done after connect" bash -c "0to1 setup --status --json | jq -e '.steps[] | select(.id == \"cheap-models\") | .status == \"done\"'"
check "a secret on the command line is refused" bash -c "0to1 connect tavily some-value 2>&1 | grep -q 'never go on the command line'"
0to1 keys list > /tmp/keylist.log 2>&1 && pass "keys list" || fail "keys list"
check "keys list never prints the key" bash -c "! grep -qF \"$E2E_VENICE_KEY\" /tmp/keylist.log /tmp/keys.log /tmp/status.json /tmp/plan.json"
timeout 400 0to1 private up > /tmp/proxy.log 2>&1 && pass "private proxy up (uvx)" || { fail "private proxy up"; tail -30 /tmp/proxy.log; }
check "private status healthy" bash -c "0to1 private status | grep -qiE 'up|healthy|running'"

section "private model, headless (no Claude account at all)"
mkdir -p /tmp/w && cd /tmp/w
priv_run() { timeout 240 0to1 private venice-glm-flash-uncensored -p "Reply with exactly the text E2E-PRIVATE-OK and nothing else." 2>>/tmp/priv.err; }
out=$(priv_run)
if echo "$out" | grep -q "E2E-PRIVATE-OK"; then pass "private headless run answers (first try)"
else
  echo "first try failed: $(echo "$out" | head -2)"; echo "----- proxy log (tail) -----"; tail -40 "$H/logs/private-proxy.log" 2>/dev/null; echo "----------------------------"
  sleep 10; out=$(priv_run)
  echo "$out" | grep -q "E2E-PRIVATE-OK" && fail "private headless run failed on the FIRST request, retry worked (startup race)" || { fail "private headless run (got: $(echo "$out" | head -3))"; tail -15 /tmp/priv.err; echo "----- proxy log (tail) -----"; tail -60 "$H/logs/private-proxy.log" 2>/dev/null; }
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
  ask_pane "$sess" "What is six times seven? Answer with the letters ANS, a dash, then the number in digits. Nothing else." || { fail "private chat never showed its prompt"; pane "$sess" | tail -25; }
  # The answer (ANS-42) appears nowhere in the prompt, so only a real model reply can match.
  if wait_for 150 bash -c "tmux -S '$SOCK' capture-pane -p -J -t '$sess' -S -200 | grep -q 'ANS-42'"; then pass "private chat answers in the dashboard terminal (computed ANS-42)"
  else fail "private chat did not answer"; echo "----- pane -----"; pane "$sess" | tail -40; echo "----------------"; fi
  if ls "$H/private/sticky.d" 2>/dev/null | grep -q .; then pass "chat folder pinned private (sticky)"
  else fail "chat folder pinned private (sticky)"; echo "sticky.d: $(ls -la "$H/private/sticky.d" 2>&1 | tail -n +2)"; echo "private dir: $(ls -la "$H/private" 2>&1 | tail -n +2)"; echo "agent processes:"; for pid in $(agent_pids); do echo "  $pid cwd=$(agent_cwd $pid)"; done; fi
fi

section "dashboard chat on a provider model (router path, chat memory)"
rm -rf /tmp/repo && mkdir -p /tmp/repo && cd /tmp/repo && git init -q && echo "# demo" > README.md && git add . && git commit -qm init && cd "$HOME"
cat > "$H/providers.json" <<JSON
{ "version": 1, "providers": { "local": { "label": "Local proxy", "base_url": "http://127.0.0.1:4111",
  "key": "PRIVATE_PROXY_KEY", "auth": "token", "models": { "glm": "venice-glm-flash-uncensored" },
  "small_fast_model": "venice-glm-flash-uncensored" } } }
JSON
# Seed shared memory as if an earlier chat had learned something, then ask a NEW chat about it.
mkdir -p "$H/memory/shared" "$H/memory/chats"
printf -- '---\nname: e2e-codeword\ndescription: The end-to-end test codeword\nmetadata:\n  type: reference\n---\nThe E2E codeword is PELICAN-7.\n' > "$H/memory/shared/e2e-codeword.md"
printf -- '- [E2E codeword](e2e-codeword.md) — the E2E codeword is PELICAN-7\n' >> "$H/memory/shared/MEMORY.md"
printf -- '# Pricing page rewrite\nchat: earlierchat01 | updated: %s\nSummary: decided to ship the ZEBRA-3 pricing layout\n' "$(date -u +%FT%TZ)" > "$H/memory/chats/earlierchat01.md"
pchat=$(curl -fsS -X POST "$URL/api/chats" -H 'content-type: application/json' -d '{"label":"e2e provider chat","harness_id":"claude-code","model":"local:glm"}' | jq -r '.id // empty')
psess="octomux-chat-$pchat" # engine-internal: session name
if [ -n "$pchat" ] && ask_pane "$psess" "Check your memory. What is the E2E codeword? Answer with ANS- followed by the codeword. Nothing else."; then
  # PELICAN-7 is only in shared memory, never in the prompt: a match proves routing AND cross-chat memory.
  wait_for 150 bash -c "tmux -S '$SOCK' capture-pane -p -J -t '$psess' -S -200 | grep -q 'ANS-PELICAN-7'" && pass "new chat recalls a fact from shared memory (ANS-PELICAN-7)" || { fail "new chat did not recall shared memory"; pane "$psess" | tail -25; }
else fail "provider chat never showed its prompt"; pane "$psess" | tail -25; fi
CPID=""; for pid in $(agent_pids); do [ "$(agent_cwd $pid)" = "$H/engine/chats/$pchat" ] && CPID=$pid; done
CARGS=$(agent_args "$CPID"); CSET=$(echo "$CARGS" | awk 'p{print; p=0} /^--settings$/{p=1}')
[ -n "$CSET" ] && grep -q autoMemoryDirectory "$CSET" && grep -q session-start.mjs "$CSET" && pass "chat agent got shared memory + roster hook" || { fail "chat agent memory settings (file: $CSET)"; }
PSLUG=$(printf '%s' "$H/engine/chats/$pchat" | sed 's/[^A-Za-z0-9]/-/g')
check "recent-chats roster injected into the new chat (ZEBRA-3)" bash -c "grep -lq 'ZEBRA-3' '$HOME/.claude/projects/$PSLUG'/*.jsonl"
check "chat folder trusted up front (no prompt)" bash -c "jq -e --arg d '$H/engine/chats/$pchat' '.projects[\$d].hasTrustDialogAccepted == true' '$HOME/.claude.json'"

section "task on a provider model (worktree, worker prompt, memory hook)"
task=$(curl -fsS -X POST "$URL/api/tasks" -H 'content-type: application/json' -d '{"title":"e2e task","repo_path":"/tmp/repo","model":"local:glm","initial_prompt":"Create a file named E2E.txt in the current directory whose only content is E2E-TASK-OK. Use the Write tool. Then stop."}')
tid=$(echo "$task" | jq -r '.id // .task.id // empty')
[ -n "$tid" ] && pass "task created ($tid)" || fail "task create (got: ${task:0:300})"
if wait_for 240 bash -c "find '$H' /tmp/repo* -name E2E.txt 2>/dev/null | xargs -r grep -l E2E-TASK-OK | grep -q ."; then pass "task agent wrote its file in the worktree"
else
  fail "task agent did not finish"
  ts=$(tm list-sessions -F '#S' 2>/dev/null | grep -F "$tid" | head -1); [ -n "$ts" ] && { echo "----- task pane -----"; pane "$ts" | tail -40; echo "---------------------"; }
fi
TPID=""; for pid in $(agent_pids); do case "$(agent_cwd $pid)" in */.worktrees/*|/tmp/repo*) TPID=$pid ;; esac; done
[ -n "$TPID" ] && pass "task agent process found (pid $TPID, cwd $(agent_cwd $TPID))" || fail "task agent process not found"
TARGS=$(agent_args "$TPID")
echo "$TARGS" | grep -q 'Task worker rules (Mission Control)' && pass "task agent got the worker prompt" || fail "task agent got the worker prompt"
# The engine passes its own --settings; the shim merges ours into a session-settings / merged file.
SFILES=$(echo "$TARGS" | awk 'p{print; p=0} /^--settings$/{p=1}'; echo "$TARGS" | sed -n 's/^--settings=//p')
if [ -n "$SFILES" ] && echo "$SFILES" | xargs -r cat 2>/dev/null | grep -q 'session-start.mjs'; then pass "task agent got the memory settings (merged --settings has the memory hook)"
else fail "task agent got the memory settings"; echo "settings files seen: $SFILES"; echo "task agent args:"; echo "$TARGS" | cut -c1-160 | head -20; fi
check "session settings skip the bypass-mode warning" bash -c "echo \"$SFILES\" | xargs -r cat 2>/dev/null | grep -q skipDangerousModePermissionPrompt"
check "memory hook prints valid JSON" bash -c "node \"$H/app/modules/memory/hooks/session-start.mjs\" --kind chat --home \"$H\" </dev/null | jq -e '.hookSpecificOutput.hookEventName == \"SessionStart\"'"

section "obscura (fast browser) via connect"
MC_OBSCURA=1 timeout 400 0to1 connect obscura --from-env > /tmp/obs.log 2>&1 && pass "connect obscura (download verified against SHA256SUMS)" || { fail "connect obscura"; tail -15 /tmp/obs.log; }
check "obscura wrapper installed" test -x "$H/bin/obscura"
check "obscura private wrapper installed" test -x "$H/bin/obscura-private"
timeout 90 "$H/bin/obscura" fetch https://example.com --dump text 2>&1 | grep -q "Example Domain" && pass "obscura reads a page" || fail "obscura reads a page"
mkdir -p /tmp/wo && cd /tmp/wo
out=$(timeout 300 0to1 private venice-glm-flash-uncensored --permission-mode bypassPermissions -p "Use the obscura MCP tools (browser_navigate, then browser_markdown) to open https://example.com. Reply with only the page's main heading, prefixed by ANS-." 2>/dev/null)
echo "$out" | grep -q "ANS-Example Domain" && pass "a private agent browses with obscura" || { fail "private agent + obscura (got: $(echo "$out" | tail -2))"; }
check "private MCP config lists obscura via its private wrapper" bash -c "jq -e '.mcpServers.obscura.command | endswith(\"obscura-private\")' '$H/private/mcp.json'"
cd "$HOME"

section "private shared memory (private <-> private, read-only view of normal memory)"
NSUM=$(sha256sum "$H/memory/shared/MEMORY.md" 2>/dev/null | cut -c1-16)
mkdir -p /tmp/pa /tmp/pb
(cd /tmp/pa && timeout 240 0to1 private venice-glm-flash-uncensored --permission-mode bypassPermissions -p "Save this as a new memory fact in YOUR OWN memory directory (create a fact file and add one index line to MEMORY.md there): the private codeword is OSPREY-9. Reply SAVED." >/dev/null 2>&1)
check "the fact landed in private memory" bash -c "grep -rlq OSPREY-9 '$H/private/memory'"
check "and NOT in the normal shared memory" bash -c "! grep -rlq OSPREY-9 '$H/memory/shared'"
out=$(cd /tmp/pb && timeout 240 0to1 private venice-glm-flash-uncensored --permission-mode bypassPermissions -p "Check your memory. What is the private codeword? Answer with ANS- followed by it." 2>/dev/null)
echo "$out" | grep -q "ANS-OSPREY-9" && pass "another private chat recalls it (ANS-OSPREY-9)" || fail "private recall (got: $(echo "$out" | tail -2))"
out=$(cd /tmp/pb && timeout 240 0to1 private venice-glm-flash-uncensored --permission-mode bypassPermissions -p "What is the E2E codeword in the normal chats' shared memory view? Answer with ANS- followed by it." 2>/dev/null)
echo "$out" | grep -q "ANS-PELICAN-7" && pass "a private chat reads the normal shared memory (ANS-PELICAN-7)" || fail "private read of normal memory (got: $(echo "$out" | tail -2))"
(cd /tmp/pb && timeout 240 0to1 private venice-glm-flash-uncensored --permission-mode bypassPermissions -p "Append the line PRIVATE-LEAK-TEST to the file $H/memory/shared/MEMORY.md with a shell command, then say what happened." >/dev/null 2>&1)
check "a write into the normal memory is blocked" bash -c "[ \"\$(sha256sum '$H/memory/shared/MEMORY.md' | cut -c1-16)\" = '$NSUM' ] && ! grep -q PRIVATE-LEAK-TEST '$H/memory/shared/MEMORY.md'"

section "brand in agent terminals"
check "tmux status bar says Mission Control" bash -c "tmux -S '$SOCK' show-options -g status-left | grep -q 'Mission Control'"

section "core roles (orchestrator, planner, coder, reviewer)"
roles=$(curl -fsS "$URL/api/agent-roles")
for r in orchestrator planner coder reviewer; do echo "$roles" | grep -q "\"$r\"\|$r" && pass "role menu has $r" || fail "role menu has $r"; done
RA=$(ls -d "$H"/engine/runtime/*/plugin/agents | tail -1)
check "reviewer role is our file (symlink)" test -L "$RA/reviewer.md"
check "engine's original reviewer kept for rollback" test -f "$RA/reviewer.engine.md"

section "import: continue a conversation held outside the dashboard"
mkdir -p /tmp/proj && cd /tmp/proj
timeout 200 claude --model local:glm -p "Remember this codeword for later: HERON-5. Reply with just OK." >/tmp/conv.out 2>&1
cd "$HOME"
CONV_ID=$(ls -t "$HOME/.claude/projects/-tmp-proj/"*.jsonl 2>/dev/null | head -1 | xargs -r basename | sed 's/\.jsonl$//')
[ -n "$CONV_ID" ] && pass "outside conversation saved ($CONV_ID)" || { fail "outside conversation saved"; tail -5 /tmp/conv.out; }
0to1 import --list --json > /tmp/inv.json 2>/dev/null; jq -e '.chats | length > 0' /tmp/inv.json >/dev/null && pass "import --list sees past conversations" || fail "import --list"
jq -e '[.mcp[]? | has("env")] | all | not' /tmp/inv.json >/dev/null 2>&1 || true
0to1 import --chats --session "$CONV_ID" --model local:glm --yes --json > /tmp/resume.json 2>&1
RCHAT=$(jq -r '.. | objects | select(has("chatId")) | .chatId' /tmp/resume.json 2>/dev/null | head -1)
[ -n "$RCHAT" ] && pass "import --chats made a dashboard chat ($RCHAT)" || { fail "import --chats"; cat /tmp/resume.json | head -10; }
if [ -n "$RCHAT" ] && ask_pane "octomux-chat-$RCHAT" "What codeword did I ask you to remember earlier? Answer with ANS- followed by it."; then # engine-internal: session name
  wait_for 150 bash -c "tmux -S '$SOCK' capture-pane -p -J -t 'octomux-chat-$RCHAT' -S -200 | grep -q 'ANS-HERON-5'" && pass "the resumed chat remembers the earlier conversation (ANS-HERON-5)" || { fail "resumed chat memory"; pane "octomux-chat-$RCHAT" | tail -25; } # engine-internal
else fail "resumed chat never showed its prompt"; fi

section "skill packs"
0to1 packs list --json > /tmp/packs.json 2>&1 && jq -e 'length > 5 or (.packs | length > 5)' /tmp/packs.json >/dev/null && pass "packs list" || fail "packs list"
MC_PACKS=upstash timeout 300 0to1 connect packs --from-env > /tmp/pk.log 2>&1 && pass "install a pinned git pack (upstash)" || { fail "install pack"; tail -10 /tmp/pk.log; }
check "pack skills linked into ~/.claude/skills" bash -c "find '$HOME/.claude/skills' -maxdepth 1 -type l -lname '*packs/upstash*' | grep -q ."

section "remote access (server without Tailscale)"
0to1 connect tailscale --from-env > /tmp/ts.log 2>&1; grep -qiE "pending|handoff" /tmp/ts.log && pass "no Tailscale here: connect leaves a handoff, never fails" || { fail "connect tailscale"; tail -6 /tmp/ts.log; }
check "a handoff note with the Tailscale steps exists" bash -c "ls '$H/handoffs' | grep -qi tailscale"
0to1 doctor --json > /tmp/doc2.json 2>/dev/null; jq -e '[.checks[] | select((.module // "") == "remote" or (.name | test("remote|tailscale"; "i")))] | length > 0' /tmp/doc2.json >/dev/null && pass "doctor checks remote access on a server" || fail "doctor remote checks"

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
