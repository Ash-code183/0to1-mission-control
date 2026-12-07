#!/usr/bin/env bash
# Commit, tag and zip the dev bundle, and copy it to the owner's laptop when one is configured: bash handoff.sh <project-dir>
# Laptop = laptop.host / laptop.user / laptop.handoffDir in the Mission Control config (override: LAPTOP_HOST, LAPTOP_USER,
# LAPTOP_HANDOFF_DIR). LAPTOP_HOST=none skips the copy.
# Bundle = README.md DEV.md FIXES.md states.json design.html shots/ (+ src/ for coding agents). No secrets live in a design project.
set -euo pipefail
dir=$(cd "${1:?usage: handoff.sh <project-dir>}" && pwd); name=$(basename "$dir")
cfg() { node -e 'try{const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=process.argv[2].split(".").reduce((o,k)=>o?.[k],c);if(v)console.log(v)}catch{}' "${MC_HOME:-$HOME/.0to1}/config.json" "$1" 2>/dev/null || true; }
ver=$(sed -n 's/^Version:[[:space:]]*\([^[:space:]]*\).*/\1/p' "$dir/README.md" | head -1)
[ -n "$ver" ] || { echo "no 'Version:' line in $dir/README.md"; exit 1; }
cd "$dir" && git add -A && (git -c user.name=designer -c user.email=designer@localhost commit -qm "$ver" >/dev/null || true) && (git tag -f "$ver" >/dev/null)
items=(README.md DEV.md states.json design.html shots src); [ -f FIXES.md ] && items+=(FIXES.md)
mkdir -p dist && rm -f "dist/$name-$ver.zip" && zip -qr "dist/$name-$ver.zip" "${items[@]}"
host=${LAPTOP_HOST:-$(cfg laptop.host)}; user=${LAPTOP_USER:-$(cfg laptop.user)}
hdir=${LAPTOP_HANDOFF_DIR:-$(cfg laptop.handoffDir)}; hdir=${hdir:-'~/Desktop/0to1'}; rdir=${hdir#\~/}
target=${user:+$user@}$host
if [ -z "$host" ] || [ "$host" = none ]; then
  echo "laptop copy skipped (no laptop configured). Tell the owner where the zip is: 0to1 handoff new $name"
elif ssh -o BatchMode=yes -o ConnectTimeout=15 "$target" "mkdir -p '$rdir/$name'" 2>/dev/null; then
  rsync -a "${items[@]}" "dist/$name-$ver.zip" "$target:$rdir/$name/" && echo "laptop: $hdir/$name/ ($ver)"
else
  echo "laptop offline: copy skipped ($ver). Run this script again when it is back, or tell the owner with: 0to1 handoff new $name"
fi
echo "zip: $dir/dist/$name-$ver.zip"
