#!/usr/bin/env bash
# End-to-end test on a clean machine (Docker). Installs from a clean export of the committed repo,
# runs scripts/e2e/inside.sh as a normal user, and removes the container afterwards.
#   scripts/e2e-docker.sh --key-file <file with E2E_VENICE_KEY=...>  [--claude <path to claude binary>]
# The container has its own network namespace: it cannot reach services on this host's loopback.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KEYFILE=""; CLAUDE_BIN="$(readlink -f "$(command -v claude)" 2>/dev/null || true)"
while [ $# -gt 0 ]; do case "$1" in
  --key-file) KEYFILE="$2"; shift 2 ;;
  --claude) CLAUDE_BIN="$2"; shift 2 ;;
  *) echo "unknown option $1" >&2; exit 2 ;;
esac; done
[ -n "$KEYFILE" ] && [ -f "$KEYFILE" ] || { echo "need --key-file" >&2; exit 2; }
[ -x "$CLAUDE_BIN" ] || { echo "need a claude binary (--claude)" >&2; exit 2; }
ARCH=$(uname -m); case "$ARCH" in aarch64|arm64) A=arm64 ;; x86_64) A=x64 ;; esac
ENGINE="$ROOT/engine/dist/mc-engine-linux-$A"
[ -x "$ENGINE" ] || { echo "build the engine first: engine/build.sh --target host" >&2; exit 2; }

WORK="$(mktemp -d)"; trap 'docker rm -f mc-e2e-run >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
mkdir -p "$WORK/src" "$WORK/engine"
git -C "$ROOT" archive HEAD | tar -x -C "$WORK/src"          # committed files only, like a real clone
cp "$ENGINE" "$WORK/engine/"
docker build -q -t mc-e2e:local "$ROOT/scripts/e2e" >/dev/null
docker run --rm --name mc-e2e-run \
  -v "$WORK/src:/src:ro" -v "$WORK/engine:/opt/mc-engine:ro" -v "$CLAUDE_BIN:/opt/claude/claude:ro" \
  --env-file "$KEYFILE" \
  mc-e2e:local bash /src/scripts/e2e/inside.sh
