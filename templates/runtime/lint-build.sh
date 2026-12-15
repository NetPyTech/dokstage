#!/usr/bin/env bash
# Runs what the project already defines (npm lint/build, tsc, ruff). Falls back to oxlint / ruff when no linter is defined.
set -euo pipefail

if [ -f package.json ]; then
  # install with the package manager the project uses (npm install breaks pnpm/yarn workspaces)
  if [ -f pnpm-lock.yaml ]; then
    corepack pnpm install --frozen-lockfile
  elif [ -f yarn.lock ]; then
    corepack yarn install --immutable || corepack yarn install --frozen-lockfile
  elif [ -f package-lock.json ]; then
    npm ci
  else
    npm install
  fi
  has_script() { node -e "process.exit(require('./package.json').scripts?.['$1'] ? 0 : 1)"; }
  if has_script lint; then npm run lint; else npx --yes "oxlint@${OXLINT_VERSION:?}"; fi
  if [ -f tsconfig.json ]; then
    # never `npx tsc`: without a local typescript, npx installs an unrelated package named "tsc"
    if [ -x node_modules/.bin/tsc ]; then
      node_modules/.bin/tsc --noEmit
    else
      echo "::warning::tsconfig.json found but typescript is not installed (add it to devDependencies); skipping the typecheck"
    fi
  fi
  if has_script build; then npm run build; fi
fi

if [ -f pyproject.toml ] || [ -f requirements.txt ]; then
  venv="${RUNNER_TEMP:-$(mktemp -d)}/dokstage-venv"
  python3 -m venv "$venv"
  "$venv/bin/pip" install --quiet "ruff==${RUFF_VERSION:?}"
  "$venv/bin/ruff" check .
fi
