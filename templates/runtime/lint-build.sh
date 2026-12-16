#!/usr/bin/env bash
# Runs what the project already defines (npm lint/build, tsc, ruff). Falls back to oxlint / ruff when no linter is defined.
# A failure does not stop the rest: everything that is wrong is reported at once, then the script exits 1.
set -euo pipefail

# -P: Node only runs apps.mjs as a script when given its real path, not one through a symlink
here="$(cd "$(dirname "$0")" && pwd -P)"
root="$PWD"

has_script() { node -e "process.exit(require('./package.json').scripts?.['$1'] ? 0 : 1)"; }

failed=()
root_broken=no
# check <label> <command...>: run it, and remember a failure without stopping
check() {
  local label="$1"
  shift
  if "$@"; then return 0; fi
  failed+=("$label")
  echo "::error::$label failed"
  return 1
}

# node_checks <yes: install | alone: install an app folder outside the root workspace | no: already installed>
install_deps() {
  # install with the package manager the project uses (npm install breaks pnpm/yarn workspaces)
  if [ -f pnpm-lock.yaml ]; then
    # without --ignore-workspace, pnpm (before 10) installs the workspace above instead of this folder
    if [ "$1" = alone ] && [ ! -f pnpm-workspace.yaml ]; then
      corepack pnpm install --ignore-workspace --frozen-lockfile
    else
      corepack pnpm install --frozen-lockfile
    fi
  elif [ -f yarn.lock ]; then
    corepack yarn install --immutable || corepack yarn install --frozen-lockfile
  elif [ -f package-lock.json ]; then
    npm ci
  else
    npm install
  fi
}

node_checks() {
  local where="${2:-repo root}"
  # without dependencies, lint and build would only add noise
  if [ "$1" != no ] && ! check "$where: install" install_deps "$1"; then
    if [ "$1" = yes ]; then root_broken=yes; fi
    return 0
  fi
  if has_script lint; then check "$where: lint" npm run lint || true; else check "$where: lint" npx --yes "oxlint@${OXLINT_VERSION:?}" || true; fi
  if [ -f tsconfig.json ]; then
    # never `npx tsc`: without a local typescript, npx installs an unrelated package named "tsc"
    tsc=node_modules/.bin/tsc
    if [ ! -x "$tsc" ] && [ "$1" = no ]; then tsc="$root/node_modules/.bin/tsc"; fi # hoisted by the root install
    if [ -x "$tsc" ]; then
      check "$where: typecheck" "$tsc" --noEmit || true
    else
      echo "::warning::tsconfig.json found but typescript is not installed (add it to devDependencies); skipping the typecheck"
    fi
  fi
  if has_script build; then check "$where: build" npm run build || true; fi
}

python_checks() {
  venv="${RUNNER_TEMP:-$(mktemp -d)}/dokstage-venv"
  python3 -m venv "$venv" && "$venv/bin/pip" install --quiet "ruff==${RUFF_VERSION:?}" && "$venv/bin/ruff" check .
}

has_python() { [ -f pyproject.toml ] || [ -f requirements.txt ]; }

root_node=no
root_python=no
if [ -f package.json ]; then root_node=yes; fi
if has_python; then root_python=yes; fi

if [ "$root_node" = yes ]; then node_checks yes; fi
if [ "$root_python" = yes ]; then check "repo root: ruff" python_checks || true; fi

# Several apps (DOKPLOY_APPS): the root rarely covers them all, so check each app folder too.
if [ -n "${DOKPLOY_APPS:-}" ]; then
  dirs="$(node "$here/apps.mjs" dirs)"
  while read -r -u 3 dir; do
    if ! cd "$root/$dir" 2>/dev/null; then
      failed+=("$dir: folder not found")
      echo "::error::$dir: folder not found"
      continue
    fi
    if [ "$PWD" = "$root" ]; then
      if [ "$root_node" = no ] && [ "$root_python" = no ]; then
        echo "::warning::an app covers the whole repo (.), but the root has no package.json or Python project file, so nothing was linted or built for it"
      fi
      continue
    fi
    echo "== $dir"
    if [ -f package.json ]; then
      # the root install covered a workspace member; installing again inside it would undo that install
      if (cd "$root" && node "$here/apps.mjs" member "$dir"); then
        if [ "$root_broken" = yes ]; then
          echo "::warning::$dir: not checked, because the install at the repo root failed"
        else
          node_checks no "$dir"
        fi
      else
        node_checks alone "$dir"
      fi
    fi
    # ruff at the root already covers subfolders
    if [ "$root_python" = no ] && has_python; then check "$dir: ruff" python_checks || true; fi
    if [ ! -f package.json ] && ! has_python && { [ "$root_python" = no ] || [ -z "$(find . -name '*.py' -print -quit)" ]; }; then
      echo "::warning::$dir: no package.json or Python project file, so nothing was linted or built there"
    fi
  done 3<<< "$dirs"
fi

if [ "${#failed[@]}" -gt 0 ]; then
  echo "Lint, typecheck and build failed:"
  printf '  - %s\n' "${failed[@]}"
  exit 1
fi
