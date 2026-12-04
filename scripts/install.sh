#!/usr/bin/env sh
set -eu

HOST_TARGET="all"
SCOPE="user"
PROFILE=""
WORKSPACE="$(pwd)"
NO_UI=""
DRY_RUN=""
ACTION="install"

require_arg() {
  if [ "$#" -lt 2 ] || [ -z "$2" ]; then
    echo "Error: Option $1 requires a value." >&2
    exit 1
  fi
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --host=*) HOST_TARGET="${1#--host=}"; shift ;;
    --host) require_arg "$1" "${2-}"; HOST_TARGET="$2"; shift 2 ;;
    --scope=*) SCOPE="${1#--scope=}"; shift ;;
    --scope) require_arg "$1" "${2-}"; SCOPE="$2"; shift 2 ;;
    --profile=*) PROFILE="${1#--profile=}"; shift ;;
    --profile) require_arg "$1" "${2-}"; PROFILE="$2"; shift 2 ;;
    --workspace=*) WORKSPACE="${1#--workspace=}"; shift ;;
    --workspace) require_arg "$1" "${2-}"; WORKSPACE="$2"; shift 2 ;;
    --no-ui) NO_UI="--no-ui"; shift ;;
    --dry-run) DRY_RUN="--dry-run"; shift ;;
    --uninstall) ACTION="uninstall"; shift ;;
    -*)
      echo "Error: Unknown option $1" >&2
      exit 1
      ;;
    *) HOST_TARGET="$1"; shift ;;
  esac
done

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js >= 22.15.0 is required." >&2
  exit 1
fi

node -e 'const [maj,min]=process.versions.node.split(".").map(Number); if (maj<22 || (maj===22 && min<15)) process.exit(1);' || {
  echo "Error: Node.js >= 22.15.0 is required." >&2
  exit 1
}

set -- "$ACTION" "$HOST_TARGET" --scope "$SCOPE" --workspace "$WORKSPACE"
[ -n "$PROFILE" ] && set -- "$@" --profile "$PROFILE"
[ -n "$NO_UI" ] && set -- "$@" "$NO_UI"
[ -n "$DRY_RUN" ] && set -- "$@" "$DRY_RUN"

ensure_pnpm() {
  if command -v pnpm >/dev/null 2>&1; then
    return 0
  fi
  if command -v corepack >/dev/null 2>&1; then
    corepack enable >/dev/null 2>&1 || true
  fi
  if ! command -v pnpm >/dev/null 2>&1; then
    echo "Error: pnpm is required to build ARM from source." >&2
    exit 1
  fi
}

install_deps_and_build() {
  ensure_pnpm
  if [ -f "./pnpm-lock.yaml" ]; then
    pnpm install --frozen-lockfile
  else
    pnpm install --lockfile=false
  fi
  pnpm build
}

if [ -f "./packages/cli/package.json" ]; then
  install_deps_and_build
  exec node "./packages/cli/dist/bin.js" "$@"
fi

if command -v pnpm >/dev/null 2>&1 && pnpm add -g "@windki/arm-cli" >/dev/null 2>&1 && command -v arm >/dev/null 2>&1; then
  exec arm "$@"
fi

if command -v npm >/dev/null 2>&1 && npm install -g "@windki/arm-cli" >/dev/null 2>&1 && command -v arm >/dev/null 2>&1; then
  exec arm "$@"
fi

if ! command -v git >/dev/null 2>&1; then
  echo "Error: Could not install @windki/arm-cli from npm and git is unavailable." >&2
  exit 1
fi

REPO_DIR="${HOME}/.arm/repo"
if [ ! -d "${REPO_DIR}/.git" ]; then
  mkdir -p "$(dirname "$REPO_DIR")"
  git clone --depth 1 "https://github.com/WIndki/ARM-Framework-Plugin.git" "$REPO_DIR"
else
  git -C "$REPO_DIR" pull --ff-only
fi

cd "$REPO_DIR"
install_deps_and_build
exec node "./packages/cli/dist/bin.js" "$@"
