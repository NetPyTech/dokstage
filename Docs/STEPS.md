# Step files: add tests and database migrations to the Dokstage pipeline

Steps let a repository add its own checks and tasks, such as tests, database migrations and seeding, without editing the workflow. The pipeline reads every file in `.dokstage/steps/` at run time.

This page follows the order you work in: [create a step](#create-a-step), [write its commands](#write-the-commands), [give it secrets](#environment-variables-and-secrets), [choose where it runs](#where-a-step-runs), then [check and push](#check-it-and-push). After that: [examples](#examples), the [file format](#file-format) and [limits](#limits-and-cautions).

**Do you need a migration step at all?** If your app already migrates its database when its container starts, you do not. Add one when you run migrations yourself, or want a failed migration to stop the deploy. If you add one, switch the automatic migration off in the app so it does not run twice.

## Create a step

Run this in your project folder:

```bash
dokstage add migrate
```

`add` asks where the step should run. Press Enter for the usual place for that name:

```
  1) after the config check  [config-check]
  2) after the secrets scans  [secrets-scan]
  3) after the security scans  [security-scans]
  4) after lint and build  [lint-build]
  5) after all checks pass, before the deploy  [checks] (only if everything before passed)
  6) after the deploy, before the health check  [deploy] (only if everything before passed)
  7) after the health check  [health-check] (only if everything before passed)
Where should it run? (number or name) [checks]:
```

| Name | Usual place |
|---|---|
| `test`, `e2e`, or any other name | after lint and build, with the other checks |
| any name containing `migrat` (`migrate`, `migrate-api`, `db-migrate`) | after all checks pass, before the deploy |
| any name with `seed` or `smoke` as a word (`seed`, `db-seed`, `api-smoke`) | after the health check |

`add` writes `.dokstage/steps/<name>.yml` and never overwrites one. Names are lowercase letters, digits and dashes, starting with a letter or digit (`db-migrate2` is fine, `../x`, `Test` and `a b` are rejected), and cannot be a position name such as `deploy`.

## Write the commands

Open the new file and write your commands under `run:`. They run from the repository root, so `cd` into the app's folder first. A step passes only if its commands succeed, and every step must pass (`required: false` is no longer accepted; delete the line from older step files).

A freshly generated step has only comments in `run:`, and the pipeline refuses it (`run is empty`). This is deliberate: an unfinished step must never look like a passing one.

## Environment variables and secrets

A database URL, an API token and so on. Where you set it depends on who reads it:

| Who needs it | Where to set it |
|---|---|
| A pipeline step (migrations, tests) | a **GitHub secret**, listed in the step file |
| Your running app | Dokploy: the application's **Environment** tab, then redeploy |

Dokstage does not copy values from one to the other. A migration step and your app usually both need the database URL, so set it in both places.

**Add, change, list or remove a secret.** Run these in your project folder, or use **Settings → Secrets and variables → Actions → New repository secret** on GitHub:

```bash
gh secret set STAGING_DATABASE_URL       # asks for the value; run it again to change it
gh secret list                           # names only; values cannot be read back
gh secret delete STAGING_DATABASE_URL
```

Use repository (or organization) secrets. GitHub *environment* secrets are not visible to this pipeline. A name uses letters, digits and `_`, does not start with a digit, and must not start with `GITHUB_`.

**Use it in a step.** List the names in `secrets:`; each becomes an environment variable with the same name, and the step gets no others:

```yaml
phase: pre-deploy
secrets: [STAGING_DATABASE_URL, STAGING_DB_PASSWORD]
run: |
  cd backend
  DATABASE_URL="$STAGING_DATABASE_URL" python manage.py migrate
```

The line above also shows how to give a value the name your tool expects. A listed secret that does not exist fails the step and names it. A value that is not secret can be written straight into `run:` (`export APP_ENV=staging`); GitHub *variables* are not passed to steps.

A changed secret is used from the next run, with nothing to commit. A changed step file has to be committed and pushed.

## Where a step runs

`dokstage add` asks, `dokstage move <name>` asks again, and `dokstage steps` shows the result. `--after=<where>` answers without a question. The answer is saved in the step file as `after:`:

| `after:` | `phase:` | Runs |
|---|---|---|
| `config-check` | `test` | after the config check |
| `secrets-scan` | `test` | after the secrets scans |
| `security-scans` | `test` | after the dependency, code, Docker and workflow scans |
| `lint-build` (default for `test`, `e2e` and other names) | `test` | after lint and build |
| `checks` (default for names containing `migrat`) | `pre-deploy` | **only when every check passed**, before the deploy |
| `deploy` | `post-deploy` | after the deploy, before the health check |
| `health-check` (default for `seed`, `smoke`) | `post-deploy` | after the health check |
| another step's file name, without `.yml` | same as that step | right after that step |

Steps in the same place run in filename order.

**Failures.** A `test` step is a check: it runs even when something else failed, and the next checks still run. Every other step runs only when everything before it passed, and its failure stops what follows. Nothing is deployed unless every check passed. A failure after the deploy marks the run failed; the deploy is not undone. Moving a migration among the checks means it runs even when checks fail, and `move` tells you so.

To order two steps, name one after the other: `after: migrate-api`. Steps run from the repository root, once per push. In a repository with [several applications](SETUP.md#several-applications-in-one-repo), `cd` into the app's folder first, for example `cd backend && npm test`.

## Delete or rename a step

There is no command for this: delete or rename the file in `.dokstage/steps/`. If another step has `after:` with that name, give it a new place first (`dokstage move <other>`), or edit its `after:` line if the file is already gone. Otherwise `dokstage steps` and the pipeline stop with `unknown position`. Commit with `git add -A .dokstage`, which also records deleted files.

## Check it and push

```bash
dokstage steps      # the whole pipeline, with your steps (+) in place
dokstage doctor     # also reads every step file
git add .dokstage
git commit -m "Add migration step"
git push origin staging
```

`steps` shows, for example:

```
  ...
  Lint, typecheck and build
+ migrate-api  (migrate-api.yml, only if all checks pass)
+ migrate-worker  (migrate-worker.yml, only if all checks pass)
  Dokploy deploy
  Health check
```

The next run lists each step by name in its log and email. To change its place later, run `dokstage move <name>`.

## Examples

**Unit tests**
```yaml
phase: test
run: |
  cd backend
  npm ci
  npm test
```

**Migrations: Django**
```yaml
name: Migrate staging database
phase: pre-deploy
secrets: [STAGING_DATABASE_URL]
run: |
  cd backend
  python3 -m venv "$RUNNER_TEMP/migrate-venv"
  "$RUNNER_TEMP/migrate-venv/bin/pip" install -q -r requirements.txt
  DATABASE_URL="$STAGING_DATABASE_URL" "$RUNNER_TEMP/migrate-venv/bin/python" manage.py migrate
```

The runner needs a Python new enough for your requirements, and `python3-venv`.

**Migrations: Prisma (Node)**
```yaml
name: Migrate API database
phase: pre-deploy
secrets: [STAGING_DATABASE_URL]
run: |
  cd api
  npm ci
  DATABASE_URL="$STAGING_DATABASE_URL" npx prisma migrate deploy
```

**Several backends, one after the other.** One file each. The second names the first:
```bash
dokstage add migrate-api
dokstage add migrate-worker --after=migrate-api
```
Give each file its own secret (`STAGING_API_DATABASE_URL`, `STAGING_WORKER_DATABASE_URL`) and `cd`. If the first fails, the second does not run and nothing is deployed.

**End-to-end tests against a throwaway stack**
```yaml
name: End-to-end tests
phase: test
run: |
  docker compose -f docker-compose.test.yml -p "e2e-$GITHUB_RUN_ID" up -d --build
  trap 'docker compose -f docker-compose.test.yml -p "e2e-$GITHUB_RUN_ID" down -v' EXIT
  ./scripts/wait-for-http.sh http://localhost:8099
  npm run test:e2e
```

## File format

```yaml
name: Database migrations          # optional, defaults to the file name
phase: pre-deploy                  # test | pre-deploy | post-deploy (required)
after: checks                      # optional, see "Where a step runs"
secrets: [STAGING_DATABASE_URL]    # optional, names of repository secrets this step needs
run: |
  # detected: alembic.ini
  alembic upgrade head
```

| Field | Rules |
|---|---|
| `name` | free text for logs and `dokstage steps` |
| `phase` | required; one of the three phases |
| `after` | where it runs; must match the phase. Left out: the default for the phase (a `test` step named like a migration or seed is refused instead) |
| `secrets` | list of names like `[A, B]`. Only these are exported to the step; each must exist as a repository secret or the step fails naming the missing one |
| `run` | required; shell commands run with `bash -eo pipefail`. A `run` that contains only blank lines and comments is rejected as `run is empty` |

### Errors you get instead of silent surprises

- An **unknown key** (for example the typo `secerts:`) is an error naming `file:line` and the allowed keys (`name`, `phase`, `after`, `secrets`, `run`); it is never ignored.
- A **trailing comment** after a value (`phase: test # note`) is fine; `#` inside quotes is kept.
- **CRLF** (Windows) line endings and upper-case `.YML` extensions work.
- A **tab** in the indentation of a `run:` block is rejected with `file:line` (use spaces). Block styles other than plain `|` (such as `|-` or `>`) are rejected too.

### Supported YAML

Only a small subset is accepted, so mistakes are caught instead of misread: `key: value`, `[a, b]` lists, `key: |` block text, and `#` comment lines. Nested maps, tabs and duplicate keys are errors reported as `file:line`.

## Limits and cautions

- Steps are shell commands. A GitHub `uses:` action cannot go in a step file.
- Migrations run **from the CI runner**. The runner must be able to reach the staging database; if it is only reachable inside Dokploy, a `pre-deploy` migration will not work from a GitHub-hosted runner.
- The step runner receives all repository secrets and exposes only the declared ones to each step. They are masked in logs, but treat step files as trusted code and review changes to them like any code that can deploy.
- Because migrations run before the deploy, the previous version of your app briefly runs against the migrated schema. Write backward-compatible migrations.
- To run one position by hand for debugging: `DOKSTAGE_SECRETS='{"NAME":"value"}' node .dokstage/run-steps.mjs --after=lint-build`.
