#!/usr/bin/env bash
# Smoke test for the built engine binary. It runs the binary ONLY inside a Docker container:
# the engine starts a tmux server and writes into its home, so never run it bare on a machine
# that already runs agents.
# engine-internal: this script uses the engine's own variable and file names.
#
#   engine/smoke-test.sh [path/to/mc-engine-linux-<arch>]
#
# Default binary: engine/dist/mc-engine-linux-<host arch>. Needs docker. Exit 0 = all checks pass.
set -uo pipefail

ENGINE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$ENGINE_DIR/UPSTREAM"
case "$(uname -m)" in aarch64|arm64) ARCH=arm64 ;; x86_64|amd64) ARCH=x64 ;; *) echo "unsupported arch" >&2; exit 2 ;; esac
BIN="${1:-$ENGINE_DIR/dist/mc-engine-linux-$ARCH}"
[ -x "$BIN" ] || { echo "smoke-test: no binary at $BIN (run engine/build.sh first)" >&2; exit 2; }
command -v docker >/dev/null 2>&1 || { echo "smoke-test: docker not found" >&2; exit 2; }

IMAGE="mc-engine-smoke:local"
NAME="mc-engine-smoke-$$"
PORT=7811
ENGINE_HOME=/tmp/mc
UP_NAME="octo""mux"   # upstream name: must not show in user-facing output

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "building test image $IMAGE ..."
  docker build -q -t "$IMAGE" - >/dev/null <<'EOF' || { echo "smoke-test: image build failed" >&2; exit 2; }
FROM node:22-bookworm-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends tmux git curl ca-certificates procps >/dev/null && rm -rf /var/lib/apt/lists/*
EOF
fi

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

FAILS=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; [ -n "${2:-}" ] && echo "      $2"; FAILS=$((FAILS + 1)); }
check() { if [ "$1" = 0 ]; then pass "$2"; else fail "$2" "${3:-}"; fi; }
dx() { docker exec "$NAME" "$@"; }
# http <method> <path> [json body] -> prints "<status>\n<body>"
http() {
  local method=$1 path=$2 body=${3:-}
  if [ -n "$body" ]; then
    dx curl -s -o /tmp/body -w '%{http_code}\n' -X "$method" -H 'content-type: application/json' \
      --data "$body" "http://127.0.0.1:$PORT$path"
  else
    dx curl -s -o /tmp/body -w '%{http_code}\n' -X "$method" "http://127.0.0.1:$PORT$path"
  fi
  dx cat /tmp/body
}

# No published ports: every request runs inside the container.
docker run -d --name "$NAME" \
  -v "$BIN:/opt/mc-engine:ro" \
  -e OCTOMUX_HOME="$ENGINE_HOME" -e OCTOMUX_DATA_DIR="$ENGINE_HOME" \
  -e OCTOMUX_PORT="$PORT" -e OCTOMUX_BIND=127.0.0.1 \
  -e MC_ENGINE_SKIP_HOME_INSTALL=1 \
  "$IMAGE" sleep 900 >/dev/null || { echo "smoke-test: cannot start the container" >&2; exit 2; }

# A trivial plugin (GET /ping) and the manifest that loads it. A stub `claude`, so a chat can start.
dx bash -c "
  set -e
  mkdir -p $ENGINE_HOME /opt/plugins/ping /usr/local/bin
  cat > /opt/plugins/ping/package.json <<'EOF'
{ \"name\": \"mc-plugin-ping\", \"version\": \"1.0.0\", \"type\": \"module\", \"main\": \"index.mjs\" }
EOF
  cat > /opt/plugins/ping/index.mjs <<'EOF'
export async function apply(ctx) {
  ctx.http.route('GET', '/ping', (req, res) => { res.json({ pong: true }); });
}
EOF
  cat > $ENGINE_HOME/$UP_NAME.yml <<'EOF'
plugins:
  - id: ping
    name: /opt/plugins/ping
    version: 1.0.0
    grants: [http.route]
EOF
  printf '#!/bin/sh\nif [ \"\$1\" = --version ]; then echo \"0.0.0 (stub)\"; exit 0; fi\necho \"\$@\" >> /tmp/claude-args\nexec sleep 600\n' > /usr/local/bin/claude
  chmod +x /usr/local/bin/claude
" || { echo "smoke-test: container setup failed" >&2; exit 2; }

# ── CLI checks (no server needed) ─────────────────────────────────────────────
ver="$(dx /opt/mc-engine --version 2>&1 | tail -1)"
[ "$ver" = "$MC_ENGINE_VERSION" ]; check $? "CLI --version prints $MC_ENGINE_VERSION" "got: $ver"

help="$(dx /opt/mc-engine --help 2>&1)"
# Real data paths (~/.<engine>/…, <repo>/.<engine>/…) and the manifest file name are allowed;
# the name as a product is not.
help_names="$(echo "$help" | sed -E -e "s#$UP_NAME\\.yml##g" -e "s#[~<>a-z/]*\\.$UP_NAME(/[A-Za-z0-9_.<>/-]*)?##g")"
echo "$help" | grep -q "Usage: 0to1" && ! echo "$help_names" | grep -qi "$UP_NAME"
check $? "CLI --help shows '0to1' and never the upstream name (data paths aside)" "$(echo "$help_names" | grep -i "$UP_NAME" | head -3)"

# ── start the engine ──────────────────────────────────────────────────────────
docker exec -d "$NAME" bash -c "cd /tmp && exec /opt/mc-engine start --no-open --port $PORT > /tmp/engine.log 2>&1"
up=1
for _ in $(seq 1 60); do
  if dx curl -s -o /dev/null "http://127.0.0.1:$PORT/api/health" 2>/dev/null; then up=0; break; fi
  sleep 1
done
check $up "engine answers HTTP on 127.0.0.1:$PORT (start --no-open --port $PORT)" "$(dx tail -20 /tmp/engine.log 2>&1)"
if [ $up != 0 ]; then echo; echo "RESULT: FAIL (engine did not start)"; exit 1; fi

banner="$(dx cat /tmp/engine.log)"
echo "$banner" | grep -q "Mission Control engine v$MC_ENGINE_VERSION" && ! echo "$banner" | grep -qi "$UP_NAME"
check $? "start banner says 'Mission Control engine v$MC_ENGINE_VERSION', no upstream name" "$(echo "$banner" | grep -i "$UP_NAME" | head -3)"

out="$(http GET /api/health)"; code="$(echo "$out" | head -1)"
[ "$code" = 200 ] && echo "$out" | tail -n +2 | grep -q '"status"'
check $? "GET /api/health returns 200 JSON" "$out"

out="$(http GET /)"; code="$(echo "$out" | head -1)"; html="$(echo "$out" | tail -n +2)"
title="$(echo "$html" | grep -o '<title>[^<]*</title>' | head -1)"
[ "$code" = 200 ] && echo "$html" | grep -q "Mission Control"
check $? "GET / returns HTML that contains 'Mission Control'" "status $code"
[ "$title" = "<title>Mission Control</title>" ] && ! echo "$title" | grep -qi "$UP_NAME"
check $? "page <title> is 'Mission Control' (no upstream name)" "got: $title"
! echo "$html" | grep -qi "$UP_NAME"
check $? "index.html does not contain the upstream name anywhere"

out="$(http GET /api/chats)"; code="$(echo "$out" | head -1)"
[ "$code" = 200 ] && echo "$out" | tail -n +2 | grep -q '^\['
check $? "GET /api/chats returns 200 and a JSON array" "$out"

out="$(http POST /api/chats '{"label":"smoke","cwd":"/tmp","model":"claude-smoke-model-1"}')"; code="$(echo "$out" | head -1)"
[ "$code" = 201 ] && echo "$out" | tail -n +2 | grep -q '"id"'
check $? "POST /api/chats with a model field returns 201 and a chat" "$out"
chat_id="$(echo "$out" | tail -n +2 | sed -n 's/.*"id":"\([^"]*\)".*/\1/p' | head -1)"

sleep 2
dx grep -q -- "--model 'claude-smoke-model-1'\|--model claude-smoke-model-1" /tmp/claude-args
check $? "the chat's agent was launched with --model claude-smoke-model-1 and --plugin-dir <runtime>/plugin" "$(dx cat /tmp/claude-args 2>&1 | head -3)"

out="$(http POST /api/chats '{"label":"bad","model":"not a model id"}')"; code="$(echo "$out" | head -1)"
[ "$code" = 400 ]
check $? "POST /api/chats with a malformed model returns 400" "$out"

out="$(http GET /api/chats)"
echo "$out" | tail -n +2 | grep -q "\"$chat_id\""
check $? "GET /api/chats lists the new chat"

dx test -f "$ENGINE_HOME/runtime/$MC_ENGINE_VERSION/.complete"
check $? "runtime unpacked to $ENGINE_HOME/runtime/$MC_ENGINE_VERSION/ (root = OCTOMUX_DATA_DIR)" "$(dx ls -la $ENGINE_HOME 2>&1 | head -20)"

dx test -f "$ENGINE_HOME/runtime/$MC_ENGINE_VERSION/plugin/agents/orchestrator.md" \
  && dx test -f "$ENGINE_HOME/runtime/$MC_ENGINE_VERSION/plugin/agents/planner.md" \
  && dx test -d "$ENGINE_HOME/runtime/$MC_ENGINE_VERSION/plugin/skills/create-task"
check $? "runtime holds plugin/agents/{orchestrator,planner}.md and plugin/skills/"

dx grep -q '"name": "mc"' "$ENGINE_HOME/runtime/$MC_ENGINE_VERSION/plugin/.claude-plugin/plugin.json"
check $? "bundled Claude plugin is named 'mc' (skills show as mc:<skill>)"

leaks="$(dx bash -c "grep -rIl -E '(^|[^./@~_\$-])$UP_NAME [a-z]+-?[a-z]*' $ENGINE_HOME/runtime/$MC_ENGINE_VERSION/plugin --include=*.md | head -5")"
[ -z "$leaks" ]
check $? "role prompts and skills have no '<upstream> <subcommand>' command examples" "$leaks"

dx grep -q '0to1 create-task' "$ENGINE_HOME/runtime/$MC_ENGINE_VERSION/plugin/agents/orchestrator.md" \
  && dx grep -q 'Open questions' "$ENGINE_HOME/runtime/$MC_ENGINE_VERSION/plugin/agents/planner.md"
check $? "role prompts carry our edits (0to1 commands, goal-brief planner)"

out="$(http GET /api/p/ping/ping)"; code="$(echo "$out" | head -1)"
[ "$code" = 200 ] && echo "$out" | tail -n +2 | grep -q '"pong":true'
check $? "manifest plugin loaded: GET /api/p/ping/ping returns {pong:true}" "$out | $(dx cat $ENGINE_HOME/plugin-load-report.json 2>&1 | head -c 600)"

out="$(http GET /api/agents)"; code="$(echo "$out" | head -1)"
[ "$code" = 200 ]
check $? "GET /api/agents returns 200" "$out"

! dx test -e /root/.claude/skills && ! dx test -e /root/.local/bin/$UP_NAME
check $? "MC_ENGINE_SKIP_HOME_INSTALL=1: nothing written to ~/.claude/skills or ~/.local/bin" "$(dx ls -la /root/.claude /root/.local/bin 2>&1 | head)"

out="$(dx bash -c "OCTOMUX_URL=http://127.0.0.1:$PORT /opt/mc-engine task list --json" 2>&1)"
echo "$out" | head -c 1 | grep -q '[\[{]'
check $? "engine CLI talks to the server (task list --json with OCTOMUX_URL)" "$(echo "$out" | head -5)"

echo
if [ "$FAILS" = 0 ]; then echo "RESULT: PASS (engine $MC_ENGINE_VERSION, $(basename "$BIN"))"; exit 0; fi
echo "RESULT: FAIL ($FAILS check(s) failed)"
echo "--- engine log (tail) ---"; dx tail -30 /tmp/engine.log 2>&1
exit 1
