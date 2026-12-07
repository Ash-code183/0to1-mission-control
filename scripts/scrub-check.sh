#!/usr/bin/env bash
# Fails when files that would be committed contain things that must never ship:
#   1. the upstream name of the dashboard engine, outside the allowlist
#      (engine/**, THIRD_PARTY_NOTICES.md, and lines that carry the comment `engine-internal`)
#   2. private-network addresses in the CGNAT range (100.64/10)
#   3. real home-folder paths (/home/<user>/, /Users/<user>/) — write $HOME or ~ instead
#   4. personal device host names (<name>s-<device>…)
#   5. private keys and API token shapes
#   6. your own extra patterns from the untracked file .scrub-private (one regex per line, # comments),
#      so personal names never live in the repo
# Usage: bash scripts/scrub-check.sh [path ...]     (default: every tracked or untracked, not ignored file)
# Prints file:line:text for every hit. Exit 0 = clean, 1 = hits, 2 = usage error.
set -uo pipefail
cd "$(dirname "$0")/.."

ENGINE_NAME="octo""mux"        # split so this file passes its own check
ALLOW_MARK="engine-internal"

list_files() {
  if [ "$#" -gt 0 ]; then
    for p in "$@"; do
      if [ -d "$p" ]; then find "$p" -type f -not -path '*/node_modules/*' -not -path '*/.git/*' -print0
      elif [ -f "$p" ]; then printf '%s\0' "$p"
      else echo "scrub-check: no such path: $p" >&2; exit 2; fi
    done
  elif git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git ls-files -z --cached --others --exclude-standard
  else
    find . -type f -not -path './node_modules/*' -not -path './.git/*' -not -path './.build/*' -print0
  fi
}

FILES=$(mktemp); HITS=$(mktemp); trap 'rm -f "$FILES" "$HITS"' EXIT
list_files "$@" | while IFS= read -r -d '' f; do
  f=${f#./}
  [ -f "$f" ] || continue                      # deleted but still in the index
  case "$f" in .scrub-private) continue ;; esac
  printf '%s\0' "$f"
done > "$FILES"

# scan <label> <grep flags> <regex> [filter]   — filter reads "file:line:text" lines and drops allowed ones
scan() {
  local label=$1 flags=$2 re=$3 filter=${4:-cat}
  [ -s "$FILES" ] || return 0
  xargs -0 grep -nHI $flags -E -e "$re" -- < "$FILES" 2>/dev/null | $filter | sed "s/^/[$label] /" >> "$HITS"
}

engine_filter() { grep -v -E "^(engine/|THIRD_PARTY_NOTICES\.md:)" | grep -v -F "$ALLOW_MARK" || true; }
# Fake secrets in test fixtures (e.g. inputs for a secret detector): allowed only in files under a
# test/ folder AND only on lines that carry the marker `scrub-allow`. Personal-data and engine-name
# rules have no such escape.
FIXTURE_MARK="scrub-allow"
fixture_filter() { grep -v -E "^[^:]*/test/[^:]*:[0-9]+:.*$FIXTURE_MARK" || true; }

scan "engine name"      "-i" "$ENGINE_NAME" engine_filter
scan "private-net IP"   ""   '(^|[^0-9.])100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]{1,3}\.[0-9]{1,3}($|[^0-9.])'
scan "home path"        ""   '/(home|Users)/[A-Za-z_][A-Za-z0-9._-]*/'
scan "device host name" "-i" '[a-z0-9]+s-(mac''book|mac''-mini|mac-studio|imac|ipad|iphone)[a-z0-9-]*'
scan "private key"      ""   '-----BEGIN [A-Z ]*PRIVATE KEY-----' fixture_filter
scan "token"            ""   '(^|[^A-Za-z0-9_-])(sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|ghp_[A-Za-z0-9]{36}|gho_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|tvly-[A-Za-z0-9_-]{20,}|[0-9]{8,10}:AA[A-Za-z0-9_-]{33})' fixture_filter

if [ -f .scrub-private ]; then
  n=0
  while IFS= read -r re || [ -n "$re" ]; do
    case "$re" in ''|'#'*) continue ;; esac
    n=$((n + 1))
    scan "private pattern $n" "-i" "$re"      # the pattern itself is not printed
  done < .scrub-private
fi

if [ -s "$HITS" ]; then
  sort -u "$HITS"
  echo
  echo "scrub-check: $(sort -u "$HITS" | wc -l | tr -d ' ') hit(s). Remove them, or for an engine name the engine really needs, add the comment: $ALLOW_MARK" >&2
  exit 1
fi
echo "scrub-check: clean ($(tr -cd '\0' < "$FILES" | wc -c | tr -d ' ') files)"
