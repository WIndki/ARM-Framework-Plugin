#!/usr/bin/env sh
set -eu

HOST_TARGET="all"
HOST_SET=0
SCOPE="user"
PROFILE=""
WORKSPACE="$(pwd)"
NO_UI=""
DRY_RUN=""
JSON=""
ACTION="install"

say() { printf '%s\n' "$*" >&2; }

run_step() {
  step="$1"
  shift
  if output=$("$@" 2>&1); then
    return 0
  else
    code=$?
    say "Error: $step failed (exit $code)."
    [ -z "$output" ] || say "$output"
    return "$code"
  fi
}

require_arg() {
  if [ -z "$2" ]; then
    say "Error: Option $1 requires a value."
    exit 1
  fi
  if [ "${3-}" != equals ]; then
    case "$2" in
      -*) say "Error: Option $1 requires a value."; exit 1 ;;
    esac
  fi
}

set_host() {
  if [ "$HOST_SET" -eq 1 ]; then
    say 'Error: Host target specified more than once.'
    exit 1
  fi
  HOST_TARGET="$1"
  HOST_SET=1
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help)
      say 'Usage: install.sh [all|dsh|codex|claude|openclaw|hermes] [--host <target>]'
      say '  [--scope user|workspace] [--profile <name>] [--workspace <dir>]'
      say '  [--no-ui] [--dry-run] [--json] [--uninstall] [-h|--help]'
      exit 0
      ;;
    --host=*) require_arg "${1%%=*}" "${1#*=}" equals; set_host "${1#*=}"; shift ;;
    --host) require_arg "$1" "${2-}"; set_host "$2"; shift 2 ;;
    --scope=*) require_arg "${1%%=*}" "${1#*=}" equals; SCOPE="${1#*=}"; shift ;;
    --scope) require_arg "$1" "${2-}"; SCOPE="$2"; shift 2 ;;
    --profile=*) require_arg "${1%%=*}" "${1#*=}" equals; PROFILE="${1#*=}"; shift ;;
    --profile) require_arg "$1" "${2-}"; PROFILE="$2"; shift 2 ;;
    --workspace=*) require_arg "${1%%=*}" "${1#*=}" equals; WORKSPACE="${1#*=}"; shift ;;
    --workspace) require_arg "$1" "${2-}"; WORKSPACE="$2"; shift 2 ;;
    --no-ui) NO_UI="--no-ui"; shift ;;
    --dry-run) DRY_RUN="--dry-run"; shift ;;
    --json) JSON="--json"; shift ;;
    --uninstall) ACTION="uninstall"; shift ;;
    -*)
      echo "Error: Unknown option $1" >&2
      exit 1
      ;;
    *) set_host "$1"; shift ;;
  esac
done

case "$HOST_TARGET" in
  all|dsh|codex|claude|openclaw|hermes) ;;
  *) say "Error: Invalid host $HOST_TARGET. Use all, dsh, codex, claude, openclaw, or hermes."; exit 1 ;;
esac
case "$SCOPE" in
  user|workspace) ;;
  *) say "Error: Invalid scope $SCOPE. Use user or workspace."; exit 1 ;;
esac

say '[1/4] Checking Node.js (>= 22.15.0)...'
if ! command -v node >/dev/null 2>&1; then
  say 'Error: Checking Node.js failed. Install Node.js 22.15.0 or newer and add it to PATH.'
  exit 127
fi
node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 15)) {
    console.error("Found " + process.version + ". Install Node.js 22.15.0 or newer.");
    process.exit(1);
  }
  console.error("Node.js " + process.version + " OK");
' || { code=$?; say "Error: Checking Node.js failed (exit $code)."; exit "$code"; }

WORKSPACE="$(node -p 'require("node:path").resolve(process.argv[1])' -- "$WORKSPACE")" || {
  code=$?
  say "Error: Resolving the workspace path failed (exit $code)."
  exit "$code"
}
set -- "$ACTION" "$HOST_TARGET" --scope "$SCOPE" --workspace "$WORKSPACE"
[ -n "$PROFILE" ] && set -- "$@" "--profile=$PROFILE"
[ -n "$NO_UI" ] && set -- "$@" "$NO_UI"
[ -n "$DRY_RUN" ] && set -- "$@" "$DRY_RUN"
[ -n "$JSON" ] && set -- "$@" "$JSON"

ensure_pnpm() {
  if command -v pnpm >/dev/null 2>&1; then
    return 0
  fi
  if command -v corepack >/dev/null 2>&1; then
    run_step 'Enabling pnpm with Corepack' corepack enable
  fi
  if ! command -v pnpm >/dev/null 2>&1; then
    echo "Error: pnpm is required to build ARM from source." >&2
    exit 1
  fi
}

install_deps_and_build() {
  say '[3/4] Installing dependencies and building ARM...'
  ensure_pnpm
  say 'Installing dependencies with pnpm...'
  if [ -f "./pnpm-lock.yaml" ]; then
    run_step 'Installing dependencies' pnpm install --frozen-lockfile
  else
    run_step 'Installing dependencies' pnpm install --lockfile=false
  fi
  say 'Building ARM packages...'
  run_step 'Building ARM' pnpm build
}

run_arm() {
  say "[4/4] Running ARM $ACTION for $HOST_TARGET..."
  if "$@"; then
    if [ -n "$DRY_RUN" ]; then
      say "ARM $ACTION preview completed."
    else
      say "ARM $ACTION completed."
    fi
  else
    code=$?
    say "Error: ARM $ACTION for $HOST_TARGET failed (exit $code)."
    exit "$code"
  fi
}

say '[2/4] Preparing ARM CLI...'
if [ -f "./packages/cli/package.json" ]; then
  say 'Using the local ARM source checkout.'
  install_deps_and_build
  run_arm node "./packages/cli/dist/bin.js" "$@"
  exit 0
fi

global_code=1
for manager in pnpm npm; do
  if ! command -v "$manager" >/dev/null 2>&1; then continue; fi
  say "Installing @windki/arm-cli globally with $manager..."
  subcommand=install
  if [ "$manager" = pnpm ]; then subcommand=add; fi
  if run_step "Global installation with $manager" "$manager" "$subcommand" -g '@windki/arm-cli'; then
    if command -v arm >/dev/null 2>&1; then
      say '[3/4] Using the packaged ARM CLI.'
      run_arm arm "$@"
      exit 0
    fi
    say 'The installed arm command is unavailable on PATH.'
    global_code=1
  else
    global_code=$?
  fi
done

if ! command -v git >/dev/null 2>&1; then
  say 'Error: Preparing ARM CLI failed. The global CLI is unavailable and Git was not found.'
  exit "$global_code"
fi

say 'The global ARM CLI is unavailable. Building from Git source.'
REPO_DIR="${HOME}/.arm/repo"
if [ ! -d "${REPO_DIR}/.git" ]; then
  say "Cloning ARM into $REPO_DIR..."
  run_step 'Creating the ARM source directory' mkdir -p "$(dirname "$REPO_DIR")"
  run_step 'Cloning ARM source' git clone --depth 1 'https://github.com/WIndki/ARM-Framework-Plugin.git' "$REPO_DIR"
else
  say "Updating ARM source in $REPO_DIR..."
  run_step 'Updating ARM source' git -C "$REPO_DIR" pull --ff-only
fi

cd "$REPO_DIR" || { say 'Error: Opening the ARM source directory failed.'; exit 1; }
install_deps_and_build
run_arm node './packages/cli/dist/bin.js' "$@"
