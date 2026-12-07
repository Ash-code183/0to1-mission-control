#!/usr/bin/env bash
# Start a design project from the standard template: bash new.sh <app-slug>
# Creates ~/projects/<app>-design (git), the persistent home of the design. Never keep design sources only in a scratchpad.
set -euo pipefail
app=${1:?usage: new.sh <app-slug>}; dir="${DESIGN_HOME:-$HOME/projects}/$app-design"
[ -e "$dir" ] && { echo "exists: $dir (read its README.md)"; exit 1; }
mkdir -p "$(dirname "$dir")"; cp -r "$(dirname "$0")/../templates/html-design" "$dir"
for f in README.md DEV.md; do sed "s/__APP__/$app/g" "$dir/$f" > "$dir/$f.tmp" && mv "$dir/$f.tmp" "$dir/$f"; done
mkdir -p "$dir/shots" "$dir/reviews"; printf "dist/\n" > "$dir/.gitignore"
cd "$dir" && git init -q && python3 build.py && git add -A && git -c user.name=designer -c user.email=designer@localhost commit -qm "v1: scaffold" && echo "created $dir"
