#!/usr/bin/env bash
# 0to1 Mission Control installer.
#   curl -fsSL https://0to1.space/install.sh | bash
#   curl -fsSL https://0to1.space/install.sh | bash -s -- --yes        (ask nothing)
#
# Options:
#   --from <dir>    Install from a local copy of the repo (for tests and offline installs)
#   --no-setup      Install the app and the `0to1` command only; do not run setup
#   every other option goes to `0to1 setup` (--yes, --reconfigure, --engine-bin <file>, …)
#
# Environment:
#   MC_HOME      home folder of the install        (default ~/.0to1)
#   MC_APP_DIR   where the app goes                (default $MC_HOME/app)
#   MC_BIN_DIR   where the `0to1` command goes     (default ~/.local/bin)
#   MC_REPO      GitHub repository                 (default Ash-code183/0to1-mission-control)
#   MC_REF       branch or tag to install          (default main)
# Run it again at any time: it upgrades the app in place and keeps your settings.
set -eu

MC_HOME="${MC_HOME:-$HOME/.0to1}"
APP_DIR="${MC_APP_DIR:-$MC_HOME/app}"
BIN_DIR="${MC_BIN_DIR:-$HOME/.local/bin}"
REPO="${MC_REPO:-Ash-code183/0to1-mission-control}"
REF="${MC_REF:-main}"
FROM=""
RUN_SETUP=1

say()  { printf '%s\n' "$*"; }
ok()   { printf '✓ %s\n' "$*"; }
warn() { printf '! %s\n' "$*" >&2; }
die()  { printf '✗ %s\n' "$*" >&2; exit 1; }

# ── options ───────────────────────────────────────────────────────────────────
SETUP_ARGS=""
set_args() { SETUP_ARGS="$SETUP_ARGS $(printf '%s' "$1" | sed "s/'/'\\\\''/g; s/^/'/; s/\$/'/")"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --from) [ $# -ge 2 ] || die "--from needs a folder"; FROM="$2"; shift 2 ;;
    --from=*) FROM="${1#--from=}"; shift ;;
    --no-setup) RUN_SETUP=0; shift ;;
    *) set_args "$1"; shift ;;
  esac
done

# ── system ────────────────────────────────────────────────────────────────────
case "$(uname -s)" in
  Linux) OS=linux ;;
  Darwin) OS=darwin ;;
  *) die "This system is not supported: $(uname -s). Use Linux or macOS." ;;
esac
case "$(uname -m)" in
  x86_64|amd64) ARCH=x64 ;;
  arm64|aarch64) ARCH=arm64 ;;
  *) die "This CPU is not supported: $(uname -m). Use x64 or arm64." ;;
esac
say "0to1 Mission Control installer ($OS $ARCH)"

# ── Node.js ≥ 22.13 (we never install system packages for you) ────────────────
node_hint() {
  if [ "$OS" = darwin ]; then say "    brew install node@22"
  else say "    curl -fsSL https://fnm.vercel.app/install | bash && fnm install 22"
       say "    or get it from https://nodejs.org/en/download"
  fi
}
if ! command -v node >/dev/null 2>&1; then
  warn "Node.js is not installed. Mission Control needs Node.js 22.13 or newer. Install it:"
  node_hint; die "Then run this installer again."
fi
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'; then
  warn "Node.js $(node --version) is too old. Mission Control needs 22.13 or newer. Upgrade it:"
  node_hint; die "Then run this installer again."
fi
ok "Node.js $(node --version)"

# ── the app ───────────────────────────────────────────────────────────────────
mkdir -p "$(dirname "$APP_DIR")"
if [ -n "$FROM" ]; then
  [ -f "$FROM/cli/bin/0to1.mjs" ] || die "$FROM is not a Mission Control folder (cli/bin/0to1.mjs is missing)."
  FROM="$(cd "$FROM" && pwd)"
  mkdir -p "$APP_DIR"
  if [ "$FROM" != "$(cd "$APP_DIR" && pwd)" ]; then
    # copy in place: files that left the source also leave the app (except user-added node_modules)
    if command -v rsync >/dev/null 2>&1; then
      rsync -a --delete --exclude .git --exclude node_modules --exclude .build "$FROM"/ "$APP_DIR"/
    else
      (cd "$FROM" && tar -cf - --exclude .git --exclude node_modules --exclude .build .) | (cd "$APP_DIR" && tar -xf -)
    fi
  fi
  ok "App copied from $FROM"
elif [ -d "$APP_DIR/.git" ]; then
  command -v git >/dev/null 2>&1 || die "git is not installed, and the app is a git checkout. Install git, then run this again."
  git -C "$APP_DIR" pull --ff-only || die "Could not update $APP_DIR. If you changed files there, undo the changes first."
  ok "App updated in $APP_DIR"
elif command -v git >/dev/null 2>&1 && [ ! -e "$APP_DIR/cli" ]; then
  if [ -d "$APP_DIR" ] && [ -n "$(ls -A "$APP_DIR" 2>/dev/null)" ]; then die "$APP_DIR exists and is not empty. Move it away or set MC_APP_DIR."; fi
  git clone --depth 1 --branch "$REF" "https://github.com/$REPO.git" "$APP_DIR" || die "Could not download the app from github.com/$REPO."
  ok "App downloaded to $APP_DIR"
else
  command -v curl >/dev/null 2>&1 || die "Install git or curl, then run this again."
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  curl -fsSL "https://github.com/$REPO/archive/$REF.tar.gz" -o "$TMP/app.tar.gz" || die "Could not download the app from github.com/$REPO."
  mkdir -p "$APP_DIR"
  tar -xzf "$TMP/app.tar.gz" -C "$APP_DIR" --strip-components=1 || die "Could not unpack the app."
  ok "App downloaded to $APP_DIR"
fi
CLI="$APP_DIR/cli/bin/0to1.mjs"
[ -f "$CLI" ] || die "The app is incomplete: $CLI is missing."
chmod +x "$CLI"

# ── the `0to1` command ────────────────────────────────────────────────────────
mkdir -p "$BIN_DIR"
if [ -e "$BIN_DIR/0to1" ] && [ ! -L "$BIN_DIR/0to1" ]; then
  warn "$BIN_DIR/0to1 exists and is not a link. Left as is. Run the CLI as: node $CLI"
else
  ln -sfn "$CLI" "$BIN_DIR/0to1"
  ok "Command linked: $BIN_DIR/0to1"
fi
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) warn "$BIN_DIR is not on your PATH. Add this line to your shell profile (~/.bashrc or ~/.zshrc):"
     say "    export PATH=\"$BIN_DIR:\$PATH\"" ;;
esac

# ── setup ─────────────────────────────────────────────────────────────────────
if [ "$RUN_SETUP" = 0 ]; then
  say "Installed. Next: 0to1 setup"
  exit 0
fi
export MC_HOME
# With `curl … | bash`, stdin is the script. Give setup the terminal so it can ask questions.
if [ ! -t 0 ] && [ "${MC_NONINTERACTIVE:-}" != 1 ] && case " $SETUP_ARGS " in *"'--yes'"*|*"'-y'"*) false ;; *) true ;; esac && (: </dev/tty) 2>/dev/null; then
  eval "exec node \"\$CLI\" setup $SETUP_ARGS </dev/tty"
fi
eval "exec node \"\$CLI\" setup $SETUP_ARGS"
