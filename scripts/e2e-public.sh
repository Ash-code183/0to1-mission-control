#!/usr/bin/env bash
# The stranger test: a clean container with no repo mount and no keys installs exactly as the
# README says (Claude Code from npm, then the public one-liner), starts the dashboard and checks it.
# Run it after every release:   scripts/e2e-public.sh [install URL]
set -euo pipefail
URL="${1:-https://0to1.space/install.sh}"
docker build -q -t mc-e2e:local "$(cd "$(dirname "$0")" && pwd)/e2e" >/dev/null
docker run --rm -e URL="$URL" mc-e2e:local bash -c '
set -u; f=0; ok(){ echo "PASS $*"; }; no(){ echo "FAIL $*"; f=$((f+1)); }
npm config set prefix "$HOME/.local" >/dev/null
npm i -g @anthropic-ai/claude-code >/tmp/npm.log 2>&1 && ok "Claude Code from npm" || no "npm install claude"
export PATH="$HOME/.local/bin:$PATH"
curl -fsSL "$URL" | bash -s -- --yes >/tmp/install.log 2>&1 && ok "one-liner exit 0" || { no "one-liner"; tail -30 /tmp/install.log; }
command -v 0to1 >/dev/null && ok "0to1 on PATH" || no "0to1 on PATH"
grep -q releases/download "$HOME/.0to1/state/engine.json" && ok "engine from the release: $(grep -o "v[0-9.]*/mc-engine-[a-z0-9-]*" $HOME/.0to1/state/engine.json)" || no "engine source"
grep -qi octomux /tmp/install.log && no "install log names the upstream engine" || ok "install log on brand" # engine-internal: brand check
0to1 start >/tmp/start.log 2>&1 && ok "0to1 start" || { no "0to1 start"; tail -15 /tmp/start.log; tail -25 $HOME/.0to1/logs/engine.log; }
curl -fsS http://127.0.0.1:7777/api/health >/dev/null && ok "GET /api/health" || no "health"
curl -fsS http://127.0.0.1:7777/ | grep -qi "<title>Mission Control" && ok "dashboard UI" || no "dashboard UI"
roles=$(curl -fsS http://127.0.0.1:7777/api/agent-roles || true)
for r in orchestrator planner coder reviewer designer; do echo "$roles" | grep -q "$r" && ok "role $r" || no "role $r"; done
0to1 stop >/dev/null 2>&1 && ok "0to1 stop" || no "0to1 stop"
echo; [ $f -eq 0 ] && echo "ALL PASS" || { echo "$f FAILED"; exit 1; }'
