#!/usr/bin/env bash
# Runs what the project already defines (npm lint/build, tsc, ruff). Falls back to oxlint / ruff when no linter is defined.
# A failure does not stop the rest: everything that is wrong is reported at once, then the script exits 1.
set -euo pipefail

# the folder this script lives in (its copy in RUNNER_TEMP), so apps.mjs is found from the workspace cwd
here="$(cd "$(dirname "$0")" && pwd -P)"
root="$PWD"

# `corepack pnpm install` puts no `pnpm` (or `yarn`) on PATH, so a project script such as "build": "pnpm -r build"
# would fail with "pnpm: not found"; corepack's own shims fix that
if command -v corepack >/dev/null 2>&1; then
  shims="${RUNNER_TEMP:-$(mktemp -d)}/dokstage-corepack"
  if mkdir -p "$shims" && corepack enable --install-directory "$shims" pnpm yarn; then
    export PATH="$shims:$PATH"
    # the user's steps after this one run in later workflow steps, which only see PATH through $GITHUB_PATH
    if [ -n "${GITHUB_PATH:-}" ]; then echo "$shims" >> "$GITHUB_PATH"; fi
  fi
fi

has_script() { node -e "process.exit(require('./package.json').scripts?.['$1'] ? 0 : 1)"; }
has_dep() { node -e "const p = require('./package.json'); process.exit(p.dependencies?.['$1'] || p.devDependencies?.['$1'] ? 0 : 1)"; }
# under Yarn Plug'n'Play there is no node_modules/.bin, so only yarn can find the packages' binaries
run_script() { if [ "$pnp" = yes ]; then corepack yarn run "$@"; else npm run "$@"; fi; }

failed=()
root_broken=no
root_oxlint=no
# check <label> <command...>: run it, and remember a failure without stopping
check() {
  local label="$1"
  shift
  if "$@"; then return 0; fi
  failed+=("$label")
  echo "::error::$label failed"
  return 1
}

# install_deps <yes | alone>: as for node_checks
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
    # yarn 1 accepts --immutable silently and rewrites the lockfile, so pick the flag by the lockfile format
    if grep -q '^__metadata:' yarn.lock; then corepack yarn install --immutable; else corepack yarn install --frozen-lockfile; fi
  elif [ -f package-lock.json ]; then
    npm ci
  else
    npm install
  fi
}

# node_checks <yes: install | alone: install an app folder outside the root workspace | no: already installed>
node_checks() {
  local where="${2:-repo root}" pnp=no
  # without dependencies, lint and build would only add noise
  if [ "$1" != no ] && ! check "$where: install" install_deps "$1"; then
    if [ "$1" = yes ]; then root_broken=yes; fi
    return 0
  fi
  # the root's .pnp.cjs only serves its workspace members, not an app folder installed on its own
  if [ -f .pnp.cjs ] || { [ "$1" = no ] && [ -f "$root/.pnp.cjs" ]; }; then pnp=yes; fi
  if has_script lint; then
    check "$where: lint" run_script lint || true
  elif [ "$root_oxlint" = no ]; then # oxlint at the root already went through every folder
    check "$where: lint" npx --yes "oxlint@${OXLINT_VERSION:?}" || true
    if [ "$1" = yes ]; then root_oxlint=yes; fi
  fi
  if [ -f tsconfig.json ]; then
    # never `npx tsc`: without a local typescript, npx installs an unrelated package named "tsc"
    tsc=node_modules/.bin/tsc
    if [ ! -x "$tsc" ] && [ "$1" = no ]; then tsc="$root/node_modules/.bin/tsc"; fi # hoisted by the root install
    if [ -x "$tsc" ]; then
      check "$where: typecheck" "$tsc" --noEmit || true
    elif [ "$pnp" = yes ] && has_dep typescript; then
      check "$where: typecheck" corepack yarn run tsc --noEmit || true
    else
      echo "::warning::tsconfig.json found but typescript is not installed (add it to devDependencies); skipping the typecheck"
    fi
  fi
  if has_script build; then check "$where: build" run_script build || true; fi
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
