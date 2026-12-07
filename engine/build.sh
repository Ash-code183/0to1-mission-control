#!/usr/bin/env bash
# Build the Mission Control engine binary (mc-engine) from pinned upstream + our patches.
# engine-internal: this script names the upstream project.
#
#   engine/build.sh [--target host|all|<os>-<arch>] [--test] [--keep-deps] [--no-fetch]
#
#   --target host        build for this machine only (default)
#   --target all         darwin-arm64, darwin-x64, linux-arm64, linux-x64 (for CI)
#   --target linux-x64   one named target (repeat the flag for more)
#   --test               run the upstream test suites on the patched tree before the build.
#                        The tests start tmux. Run them only in CI or in a container.
#   --keep-deps          keep .build/upstream/node_modules (default: delete after a good build)
#   --no-fetch           never use the network for git (fail if the pinned commit is not cached)
#
# Env: BUN (path to a bun binary of the pinned version), MC_UPSTREAM_MIRROR (local git repo that
#      holds the pinned commit; used in place of the network), MIN_FREE_GB (default 4).
# Output: engine/dist/mc-engine-<os>-<arch> and engine/dist/mc-engine-<os>-<arch>.sha256
set -euo pipefail

ENGINE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$ENGINE_DIR")"
BUILD_DIR="$APP_DIR/.build"
SRC="$BUILD_DIR/upstream"
DIST="$ENGINE_DIR/dist"
ALL_TARGETS=(darwin-arm64 darwin-x64 linux-arm64 linux-x64)

die() { echo "build.sh: ERROR: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }

# shellcheck source=UPSTREAM
. "$ENGINE_DIR/UPSTREAM"
: "${UPSTREAM_REPO:?}" "${UPSTREAM_COMMIT:?}" "${MC_ENGINE_VERSION:?}" "${BUN_VERSION:?}"

TARGETS=(); RUN_TESTS=0; KEEP_DEPS=0; NO_FETCH=0
while [ $# -gt 0 ]; do
  case "$1" in
    --target) [ $# -ge 2 ] || die "--target needs a value"; TARGETS+=("$2"); shift 2 ;;
    --target=*) TARGETS+=("${1#--target=}"); shift ;;
    --test) RUN_TESTS=1; shift ;;
    --keep-deps) KEEP_DEPS=1; shift ;;
    --no-fetch) NO_FETCH=1; shift ;;
    -h|--help) sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done
[ ${#TARGETS[@]} -gt 0 ] || TARGETS=(host)

host_target() {
  local os arch
  case "$(uname -s)" in Linux) os=linux ;; Darwin) os=darwin ;; *) die "unsupported OS $(uname -s)" ;; esac
  case "$(uname -m)" in aarch64|arm64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) die "unsupported arch $(uname -m)" ;; esac
  echo "$os-$arch"
}
RESOLVED=()
for t in "${TARGETS[@]}"; do
  case "$t" in
    host) RESOLVED+=("$(host_target)") ;;
    all) RESOLVED+=("${ALL_TARGETS[@]}") ;;
    darwin-arm64|darwin-x64|linux-arm64|linux-x64) RESOLVED+=("$t") ;;
    *) die "unknown target '$t' (use host, all, or one of: ${ALL_TARGETS[*]})" ;;
  esac
done

for bin in git node npm sha256sum; do
  command -v "$bin" >/dev/null 2>&1 || { [ "$bin" = sha256sum ] && command -v shasum >/dev/null 2>&1; } \
    || die "'$bin' not found on PATH"
done
sha256_of() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

mkdir -p "$BUILD_DIR" "$DIST"
free_gb="$(df -Pk "$BUILD_DIR" | awk 'NR==2 {print int($4/1024/1024)}')"
[ "$free_gb" -ge "${MIN_FREE_GB:-4}" ] || die "only ${free_gb} GB free under $BUILD_DIR (need ${MIN_FREE_GB:-4}). Free disk space first."

# ── 1. bun, pinned ────────────────────────────────────────────────────────────
step "bun $BUN_VERSION"
if [ -n "${BUN:-}" ]; then
  [ -x "$BUN" ] || die "BUN=$BUN is not executable"
elif command -v bun >/dev/null 2>&1 && [ "$(bun --version)" = "$BUN_VERSION" ]; then
  BUN="$(command -v bun)"
else
  TOOLS="$BUILD_DIR/tools"
  if [ ! -x "$TOOLS/node_modules/.bin/bun" ] || [ "$("$TOOLS/node_modules/.bin/bun" --version)" != "$BUN_VERSION" ]; then
    mkdir -p "$TOOLS"
    npm install --no-audit --no-fund --prefix "$TOOLS" "bun@$BUN_VERSION" >/dev/null
  fi
  BUN="$TOOLS/node_modules/.bin/bun"
fi
[ "$("$BUN" --version)" = "$BUN_VERSION" ] || die "bun is $("$BUN" --version), need $BUN_VERSION (set BUN=/path/to/bun)"
BUN_DIR="$BUILD_DIR/tools/shim"; mkdir -p "$BUN_DIR"; ln -sf "$BUN" "$BUN_DIR/bun"
export PATH="$BUN_DIR:$PATH"          # package.json scripts call `bun` by name
echo "using $BUN"

# ── 2. upstream source at the pinned commit ───────────────────────────────────
step "upstream source @ ${UPSTREAM_COMMIT:0:7}"
if [ ! -d "$SRC/.git" ]; then
  [ "$NO_FETCH" = 0 ] || [ -n "${MC_UPSTREAM_MIRROR:-}" ] || die "--no-fetch, but there is no cached clone at $SRC"
  git clone --quiet --no-checkout "${MC_UPSTREAM_MIRROR:-$UPSTREAM_REPO}" "$SRC"
  git -C "$SRC" remote set-url origin "$UPSTREAM_REPO"
fi
if ! git -C "$SRC" cat-file -e "$UPSTREAM_COMMIT^{commit}" 2>/dev/null; then
  [ "$NO_FETCH" = 0 ] || die "--no-fetch, and commit $UPSTREAM_COMMIT is not in $SRC"
  git -C "$SRC" fetch --quiet --tags "${MC_UPSTREAM_MIRROR:-origin}"
  git -C "$SRC" cat-file -e "$UPSTREAM_COMMIT^{commit}" 2>/dev/null || die "commit $UPSTREAM_COMMIT not found upstream"
fi
git -C "$SRC" am --abort >/dev/null 2>&1 || true
git -C "$SRC" checkout --quiet --force --detach "$UPSTREAM_COMMIT"
# Remove every untracked and generated file, but keep installed dependencies (a re-run is fast).
git -C "$SRC" clean -fdxq -e node_modules

# ── 3. patches ────────────────────────────────────────────────────────────────
step "patches"
shopt -s nullglob
PATCHES=("$ENGINE_DIR"/patches/[0-9]*.patch)
shopt -u nullglob
[ ${#PATCHES[@]} -gt 0 ] || die "no patches in $ENGINE_DIR/patches"
# Fixed identity and date: the same inputs give the same commits on every machine.
if ! GIT_COMMITTER_NAME="0to1 Mission Control" GIT_COMMITTER_EMAIL="engine@0to1.space" \
     git -C "$SRC" -c commit.gpgsign=false am --quiet --committer-date-is-author-date "${PATCHES[@]}"; then
  git -C "$SRC" am --abort >/dev/null 2>&1 || true
  die "a patch did not apply. Rebase the patches (see engine/README.md)."
fi
git -C "$SRC" log --oneline "$UPSTREAM_COMMIT..HEAD" | sed 's/^/  /'
got_version="$(node -p "require('$SRC/package.json').version")"
[ "$got_version" = "$MC_ENGINE_VERSION" ] || die "package.json version is $got_version, UPSTREAM says $MC_ENGINE_VERSION"

# ── 4. dependencies ───────────────────────────────────────────────────────────
step "dependencies"
# --ignore-scripts: the upstream postinstall installs global tools and writes into ~/.claude.
# The build needs none of it.
(cd "$SRC" && bun install --frozen-lockfile --ignore-scripts)

step "workspace packages"
for pkg in diff-engine types test-fixtures api-client plugin-api capabilities; do
  (cd "$SRC" && bun run "build:$pkg")
done

if [ "$RUN_TESTS" = 1 ]; then
  step "upstream tests (server, client, units)"
  (cd "$SRC" && bun run test)
fi

# ── 5. dashboard + embedded assets ────────────────────────────────────────────
step "dashboard (vite) and embedded assets"
(cd "$SRC" && node_modules/.bin/vite build && bun run build:assets)
[ -f "$SRC/dist/index.html" ] || die "vite build produced no dist/index.html"
[ -s "$SRC/server/assets.generated.json" ] || die "asset bundle is missing"
grep -q '<title>Mission Control</title>' "$SRC/dist/index.html" || die "dist/index.html has the wrong <title>"

# ── 6. compile ────────────────────────────────────────────────────────────────
for t in "${RESOLVED[@]}"; do
  step "compile $t"
  out="$DIST/mc-engine-$t"
  rm -f "$out" "$out.sha256"
  # Pin NODE_ENV. The minifier inlines process.env.NODE_ENV at build time; without this the value
  # comes from the build shell, and a build from a shell with no NODE_ENV takes the upstream
  # development branch (logs under the binary's own virtual path) and crashes on start with
  # "EACCES: mkdir '/$bunfs'". v0.2.0's CI build shipped with exactly that bug.
  (cd "$SRC" && NODE_ENV=production bun build --compile --minify --define 'process.env.NODE_ENV="production"' "--target=bun-$t" bin/main.js --outfile "$out")
  [ -s "$out" ] || die "no binary at $out"
  node "$ENGINE_DIR/check-build.mjs" "$out" || die "$out is not a production build"
  chmod 755 "$out"
  (cd "$DIST" && echo "$(sha256_of "mc-engine-$t")  mc-engine-$t" > "mc-engine-$t.sha256")
  echo "  $(du -h "$out" | cut -f1)  $(cat "$out.sha256")"
done
echo "$MC_ENGINE_VERSION" > "$DIST/VERSION"

if [ "$KEEP_DEPS" = 0 ]; then
  step "remove node_modules (use --keep-deps to keep them)"
  find "$SRC" -name node_modules -type d -prune -exec rm -rf {} +
fi

step "done: engine $MC_ENGINE_VERSION (upstream ${UPSTREAM_COMMIT:0:7} + ${#PATCHES[@]} patches)"
ls -l "$DIST"
