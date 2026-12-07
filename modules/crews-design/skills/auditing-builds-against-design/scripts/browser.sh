#!/usr/bin/env bash
# Start / stop the browsers an audit needs. Every start prints what to stop later.
#
#   bash browser.sh local-start  [port=9333] [workdir]   headless Chromium on this machine (signed-out captures, design boards)
#   bash browser.sh local-stop   [workdir]                stop it by PID (never pkill -f the port: it can kill your own shell)
#   bash browser.sh laptop-start [url]                    headed Chrome the owner can see and sign in to; prints the CDP URL
#   bash browser.sh laptop-stop                           close the tunnel (if any) and quit that Chrome
#   bash browser.sh serve-start <dir> [port=8765] [workdir]   static server for local design boards (127.0.0.1 only)
#   bash browser.sh serve-stop  [workdir]
#
# "Laptop" = the owner's laptop from the Mission Control config (laptop.host, laptop.user; override with
# LAPTOP_HOST / LAPTOP_USER). With no laptop configured, laptop-start opens the headed browser on this
# machine, which works when Mission Control runs on the laptop itself.
# The headed browser uses its own profile (~/.chrome-0to1). The owner's login stays there between audits.
# CDP is bound to 127.0.0.1 on both machines. Never expose it on a network address.
set -euo pipefail
cmd=${1:-}; shift || true
cfg() { node -e 'try{const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=process.argv[2].split(".").reduce((o,k)=>o?.[k],c);if(v)console.log(v)}catch{}' "${MC_HOME:-$HOME/.0to1}/config.json" "$1" 2>/dev/null || true; }
find_chrome() {
  ls -d "$HOME"/.cache/ms-playwright/chromium-[0-9]*/chrome-linux*/chrome \
        "$HOME"/Library/Caches/ms-playwright/chromium-[0-9]*/chrome-mac*/"Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" 2>/dev/null | sort -V | tail -1
}
laptop_target() {
  local host=${LAPTOP_HOST:-$(cfg laptop.host)} user=${LAPTOP_USER:-$(cfg laptop.user)}
  [ -n "$host" ] && [ "$host" != none ] || return 1
  [ -n "$user" ] && echo "$user@$host" || echo "$host"
}
SOCK="$HOME/.ssh/0to1-laptop-cdp.sock"
case "$cmd" in
  local-start)
    port=${1:-9333}; wd=${2:-${TMPDIR:-/tmp}/design-audit}; mkdir -p "$wd"
    bin=$(find_chrome)
    [ -x "$bin" ] || { echo "no cached Chromium found. Install one: npx playwright install chromium"; exit 1; }
    nohup "$bin" --headless=new --remote-debugging-port="$port" --remote-debugging-address=127.0.0.1 \
      --user-data-dir="$wd/profile" --no-first-run about:blank >/dev/null 2>&1 &
    echo $! > "$wd/chrome.pid"; sleep 3
    curl -s "127.0.0.1:$port/json/version" | grep -o '"Browser": "[^"]*"' && echo "cdp=http://127.0.0.1:$port pid=$(cat "$wd/chrome.pid")" ;;
  local-stop)
    wd=${1:-${TMPDIR:-/tmp}/design-audit}; kill "$(cat "$wd/chrome.pid")" 2>/dev/null && echo stopped || echo "not running" ;;
  serve-start)
    dir=$1; port=${2:-8765}; wd=${3:-${TMPDIR:-/tmp}/design-audit}; mkdir -p "$wd"
    (cd "$dir" && nohup python3 -m http.server "$port" --bind 127.0.0.1 >/dev/null 2>&1 & echo $! > "$wd/http.pid")
    sleep 1; echo "serving $dir on http://127.0.0.1:$port pid=$(cat "$wd/http.pid")" ;;
  serve-stop)
    wd=${1:-${TMPDIR:-/tmp}/design-audit}; kill "$(cat "$wd/http.pid")" 2>/dev/null && echo stopped || echo "not running" ;;
  laptop-start)
    url=${1:-about:blank}
    if target=$(laptop_target); then
      ssh -o BatchMode=yes -o ConnectTimeout=15 "$target" true 2>/dev/null || { echo "laptop not reachable over ssh ($target). Is it awake and on the same private network?"; exit 1; }
      if ssh -o BatchMode=yes -o ConnectTimeout=15 "$target" 'lsof -iTCP:9222 -sTCP:LISTEN' >/dev/null 2>&1; then
        echo "port 9222 already in use on the laptop: reuse that browser or stop it first (do not kill a browser you did not start)"; exit 1; fi
      ssh -o BatchMode=yes -o ConnectTimeout=15 "$target" "CFT=\"\$(ls -d \$HOME/Library/Caches/ms-playwright/chromium-[0-9]*/chrome-mac*/'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' \$HOME/.cache/ms-playwright/chromium-[0-9]*/chrome-linux*/chrome 2>/dev/null | sort -V | tail -1)\"; [ -x \"\$CFT\" ] || { echo 'no Chromium on the laptop: run npx playwright install chromium there'; exit 1; }; nohup \"\$CFT\" --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --user-data-dir=\$HOME/.chrome-0to1 --no-first-run --no-default-browser-check --window-size=1440,960 '$url' >/dev/null 2>&1 & sleep 4"
      ssh -o BatchMode=yes -o ExitOnForwardFailure=yes -M -S "$SOCK" -f -N -L 19222:127.0.0.1:9222 "$target"
      curl -s 127.0.0.1:19222/json/version >/dev/null && echo "cdp=http://127.0.0.1:19222 (laptop Chrome; the owner signs in in that window)"
    else
      wd=${TMPDIR:-/tmp}/design-audit; mkdir -p "$wd"
      bin=$(find_chrome); [ -x "$bin" ] || { echo "no cached Chromium found. Install one: npx playwright install chromium"; exit 1; }
      nohup "$bin" --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --user-data-dir="$HOME/.chrome-0to1" \
        --no-first-run --no-default-browser-check --window-size=1440,960 "$url" >/dev/null 2>&1 &
      echo $! > "$wd/headed.pid"; sleep 4
      curl -s 127.0.0.1:9222/json/version >/dev/null && echo "cdp=http://127.0.0.1:9222 (headed Chrome on this machine; no laptop configured)" \
        || { echo "headed Chrome did not start (no display on this machine?). Set laptop.host with: 0to1 setup"; exit 1; }
    fi ;;
  laptop-stop)
    if target=$(laptop_target); then
      ssh -S "$SOCK" -O exit "$target" 2>/dev/null || true
      ssh -o BatchMode=yes -o ConnectTimeout=15 "$target" 'pkill -f chrome-0to1; sleep 1; lsof -iTCP:9222 -sTCP:LISTEN >/dev/null && echo "9222 still open" || echo "laptop browser closed"'
    else
      wd=${TMPDIR:-/tmp}/design-audit; kill "$(cat "$wd/headed.pid" 2>/dev/null)" 2>/dev/null && echo "headed browser closed" || echo "not running"
    fi ;;
  *) sed -n '2,15p' "$0"; exit 1 ;;
esac
