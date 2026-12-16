# Custom CI steps: add tests and database migrations to the Dokstage pipeline

A **step** is a small file that adds your own commands to the Dokstage pipeline: unit tests, end-to-end tests, database migrations, seed data or a smoke test. You do not edit the GitHub Actions workflow. You add a file to `.dokstage/steps/`, and the pipeline reads every file there on each run.

This page goes from a quick example to the file format, then where a step runs, the commands, ready-made recipes, and the rules and limits. For what each built-in stage does, see the [pipeline reference](PIPELINE.md).

**Do you need a migration step at all?** If your app already migrates its database when its container starts, you do not. Add one when you run migrations yourself, or when you want a failed migration to stop the deploy. If you add one, switch the automatic migration off in the app, so it does not run twice.

## Contents

- [Quick start: add a test step](#quick-start-add-a-test-step)
- [The step file format](#the-step-file-format)
- [Where a step runs](#where-a-step-runs)
- [Environment variables and secrets](#environment-variables-and-secrets)
- [Commands: dokstage add, move and steps](#commands-dokstage-add-move-and-steps)
- [Recipes: tests, migrations and end-to-end tests](#recipes-tests-migrations-and-end-to-end-tests)
- [Rules, limits and cautions](#rules-limits-and-cautions)

## Quick start: add a test step

This example adds your unit tests to the pipeline. Run every command in the root folder of your repository.

**1. Create the step.**

```bash
dokstage add test
```

`add` asks where the step should run. Press Enter to accept the usual place for its name; for `test`, that is after lint and build:

```
  1) after the config check  [config-check]
  2) after the secrets scans  [secrets-scan]
  3) after the security scans  [security-scans]
  4) after lint and build  [lint-build]
  5) after all checks pass, before the deploy  [checks] (only if everything before passed)
  6) after the deploy, before the health check  [deploy] (only if everything before passed)
  7) after the health check  [health-check] (only if everything before passed)
Where should it run? (number or name) [lint-build]:
```

**2. Write the commands.** `add` created `.dokstage/steps/test.yml`. In a Node.js project with a `test` script, it looks like this:

```yaml
name: Unit tests
phase: test
after: lint-build
secrets: []
run: |
  # npm test
```

The suggested command is only a comment. The pipeline refuses a step whose `run:` holds nothing but comments (`run is empty`), so an unfinished step can never look like a passing one. Replace the comment with real commands:

```yaml
run: |
  npm ci
  npm test
```

**3. Check it.** `dokstage steps` shows the whole pipeline with your step (`+`) in place:

```
  ...
  Lint, typecheck and build
+ Unit tests  (test.yml, check)
  Dokploy deploy
  Health check
```

**4. Commit and push.**

```bash
git add .dokstage
git commit -m "Add unit test step"
git push origin staging
```

The next run lists **Unit tests** by name in its log and its email. A changed step file only takes effect once it is committed and pushed.

## The step file format

A step file is a small YAML file in `.dokstage/steps/`. The file name, without `.yml`, is the step's ID. Here is a file with every field:

```yaml
name: Database migrations          # optional, defaults to the file name
phase: pre-deploy                  # test | pre-deploy | post-deploy (required)
after: checks                      # optional, see "Where a step runs"
secrets: [STAGING_DATABASE_URL]    # optional, names of repository secrets this step needs
run: |
  # detected: alembic.ini
  alembic upgrade head
```

| Field | Required | Rules |
|---|---|---|
| `name` | no | Free text shown in the log, the email and `dokstage steps`. Defaults to the file name. |
| `phase` | yes | `test`, `pre-deploy` or `post-deploy`. See [phases](#where-a-step-runs). |
| `after` | no | Where the step runs: a position name or another step's ID. It must belong to the same phase. Left out, the step uses the phase's default position: `lint-build`, `checks` or `health-check`. A `test` step named like a migration or seed is refused instead (see the errors below). |
| `secrets` | no | A list of repository secret names, such as `[A, B]`. Only these reach the step, as environment variables. Each must exist, or the step fails and names the missing one. |
| `required` | no | Only for older files. `true` is accepted and changes nothing, because every step must pass. Any other value is an error. |
| `run` | yes | Shell commands. They run with `bash -eo pipefail`, from the repository root, so the step fails as soon as one command fails. A `run` that holds only blank lines and comments is rejected as `run is empty`. |

**Where the files live.** Files ending in `.yml` or `.yaml`, in any letter case, are read. Other files in the folder are ignored. Steps in the same place run in file name order.

### Supported YAML

Only a small part of YAML is accepted, so a mistake is caught instead of misread:

- `key: value` on one line, with optional quotes;
- lists written on one line, such as `[a, b]`;
- `key: |` followed by indented lines of text;
- `true` and `false`;
- comment lines starting with `#`.

Nested maps, lists written as `- item` lines, tabs and duplicate keys are errors.

### Step file error messages and how to fix them

Every error names the file and line, such as `migrate.yml:3: ...`. The config check, `dokstage steps` and `dokstage doctor` all report them.

- An **unknown key** (for example the typo `secerts:`) is an error naming `file:line` and the allowed keys (`name`, `phase`, `after`, `required`, `secrets`, `run`). It is never ignored.
- A **trailing comment** after a value (`phase: test # note`) is fine; a `#` inside quotes is kept.
- **CRLF** (Windows) line endings and upper-case `.YML` extensions work.
- A **tab** in the indentation of a `run:` block is rejected with `file:line` (use spaces). Block styles other than plain `|` (such as `|-` or `>`) are rejected too.
- `unknown phase '...'`: `phase` is missing or misspelled.
- `run is required (use "run: |")`, or `run is empty`: write the commands.
- `secrets must be a list of names like [MY_SECRET]`: write the names in square brackets. Each name uses letters, digits and `_`, and does not start with a digit.
- `every step must pass now: remove the "required" line`: an older file has `required: false`. Delete the line.
- `unknown position "..."`: `after:` names neither a position nor another step. This also happens when you delete or rename a step that another step follows.
- `after: checks is a "pre-deploy" position, but this step is phase: test`: the position and the phase do not match. Use `dokstage move`, which sets both.
- `after: ... goes round in a circle`: two steps each name the other in `after:`.
- `two files are named "..."`: you have both `<name>.yml` and `<name>.yaml`. Keep one.
- `"..." changes data, and a "test" step now runs even when other checks fail`: an older step file named like a migration or seed has `phase: test` and no `after:`. Run `dokstage move <name> --after=checks`, or add `after: lint-build` to keep it among the checks. See [what changed from 0.2 to 0.3](UPGRADING.md#upgrade-from-02-to-03-what-changed).

## Where a step runs

Each step runs at one **position** in the pipeline. The position also sets the step's **phase**, which decides what happens when something fails:

- A **`test`** step is a check. It runs even when another check failed, and the checks after it still run. Use it for tests and anything else that only reads the code.
- A **`pre-deploy`** step runs only when every check passed, before the deploy. Use it for database migrations.
- A **`post-deploy`** step runs only when the deploy (and everything before it) succeeded. Use it for seed data and smoke tests against the live staging app.

`dokstage add` asks for the position, `dokstage move <name>` asks again, and `dokstage steps` shows the result. `--after=<where>` answers without a question. The answer is saved in the step file as `after:`, together with the matching `phase:`.

| `after:` | `phase:` | Runs |
|---|---|---|
| `config-check` | `test` | after the config check |
| `secrets-scan` | `test` | after the Gitleaks and TruffleHog secrets scans |
| `security-scans` | `test` | after the dependency, code, Docker and workflow scans |
| `lint-build` (default for `test`) | `test` | after lint, typecheck and build |
| `checks` (default for `pre-deploy`) | `pre-deploy` | **only when every check passed**, before the deploy |
| `deploy` | `post-deploy` | after the deploy, before the health check |
| `health-check` (default for `post-deploy`) | `post-deploy` | after the health check |
| another step's ID (its file name without `.yml`) | same as that step | right after that step |

**The usual place for a name.** When you press Enter, or run `add` without a terminal and without `--after`, the step goes to the usual place for its name:

| Step name | Usual place |
|---|---|
| `test`, `e2e`, or any other name | `lint-build`: after lint and build, with the other checks |
| any name containing `migrat` (`migrate`, `migrate-api`, `db-migrate`) | `checks`: after all checks pass, before the deploy |
| any name with `seed`, `seeds`, `seeding` or `smoke` as a word (`seed`, `db-seed`, `api-smoke`) | `health-check`: after the health check |

Dokstage only recognizes these names. If a step changes a database or a server under any other name (for example `db-push` or `deploy-worker`), choose `checks` or a later position when `add` asks, or pass `--after=checks`.

**What a failure does.** Nothing is deployed unless every check passed. A failed `test` step fails the run, but the checks after it still run, so one push reports every problem. A failed `pre-deploy` or `post-deploy` step stops everything behind it. A failure after the deploy marks the run failed, but the deploy is not undone.

**A migration among the checks** would run even when other checks fail. If you place a step named like a migration, seed or smoke test at a `test` position, `add` and `move` tell you so: `note: "seed" now runs among the checks, so it runs even when other checks fail`.

**Ordering steps.** Steps at the same position run in file name order. To run one step right after another, name it in `after:`, for example `after: migrate-api`. In a repository with [several applications](SETUP.md#several-applications-in-one-repo), steps still run once per push, from the repository root, so `cd` into the app's folder first: `cd backend && npm test`.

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

**Use it in a step.** List the names in `secrets:`. Each one becomes an environment variable with the same name, and the step gets no other secrets:

```yaml
phase: pre-deploy
secrets: [STAGING_DATABASE_URL, STAGING_DB_PASSWORD]
run: |
  cd backend
  DATABASE_URL="$STAGING_DATABASE_URL" python manage.py migrate
```

The last line also shows how to pass a value under the name your tool expects. A listed secret that does not exist fails the step with `missing secret(s) NAME`.

**Values that are not secret** can be written straight into `run:`, for example `export APP_ENV=staging`. GitHub *variables* are not passed to steps. GitHub's own variables are, such as `$GITHUB_SHA`, `$GITHUB_RUN_ID` and `$RUNNER_TEMP` (a scratch folder that is safe to write to).

A changed secret is used from the next run, with nothing to commit. A changed step file has to be committed and pushed.

## Commands: dokstage add, move and steps

Run these in the repository root; they refuse to run in a subfolder. If the installed pipeline is too old to place steps, `add` and `move` ask you to run `dokstage upgrade` first.

### `dokstage add <name> [--after=<where>]`

Creates `.dokstage/steps/<name>.yml` and never overwrites an existing step.

- **The name** uses lowercase letters, digits and dashes, and starts with a letter or digit. `db-migrate2` is fine; `../x`, `Test` and `a b` are rejected. It cannot be a position name, such as `deploy`.
- **The position.** On a terminal, `add` lists every position, plus "after your step ..." for each step you already have, and asks. Answer with a number or a name, or press Enter for the [usual place for the name](#where-a-step-runs). Without a terminal, such as in a script, it uses the usual place.
- **`--after=<where>`** answers without a question: a position name, another step's ID, or a number from the list. Write it with `=`: `--after checks` is rejected with a hint.
- **The starting file.** `test`, `e2e`, `migrate`, `seed` and `smoke` get a ready-made name. `migrate` also lists `STAGING_DATABASE_URL` in `secrets:`. For `test` and `migrate`, `add` looks at the repository root and writes a suggested command as a comment, such as `# npm test`, `# pytest` or, for a detected `alembic.ini`, `# alembic upgrade head`. It detects Prisma, Alembic, Django, Knex and Drizzle.

```bash
dokstage add migrate                            # asks; Enter = after all checks pass
dokstage add e2e --after=security-scans         # no question
dokstage add migrate-worker --after=migrate-api # right after another step
```

### `dokstage move <name> [--after=<where>]`

Changes where an existing step runs. It rewrites the `after:` and `phase:` lines of the file and keeps everything else. On a terminal it asks; without one, `--after=<where>` is required. If another step follows this one and would end up in the wrong phase, the file is left unchanged and you get `not moved: ...`. Commit the change afterwards.

```bash
dokstage move seed --after=deploy
```

### `dokstage steps`

Shows the whole pipeline in run order, with your steps marked `+`. After each step it shows its file and kind: `check`, `only if all checks pass` or `after deploy`. It then checks every step file as strictly as the pipeline does, and exits with an error if one is broken, for example `test.yml:5: run is empty`. `dokstage doctor` runs the same check.

### Delete or rename a step

There is no command for this: delete or rename the file in `.dokstage/steps/`. If another step names it in `after:`, give that step a new place first with `dokstage move <other>`, or edit its `after:` line. Otherwise `dokstage steps` and the pipeline stop with `unknown position`. Commit with `git add -A .dokstage`, which also records deleted files.

### Run the steps at one position by hand

To debug one position on your computer or the runner, pass the secrets as JSON. It runs every step at that position:

```bash
DOKSTAGE_SECRETS='{"STAGING_DATABASE_URL":"postgres://..."}' node .dokstage/run-steps.mjs --after=lint-build
```

On your own computer, also set what GitHub normally provides, for example `RUNNER_TEMP=$(mktemp -d) DOKSTAGE_SECRETS='{...}' node .dokstage/run-steps.mjs --after=lint-build`.

## Recipes: tests, migrations and end-to-end tests

**Unit tests (Node.js)**
```yaml
phase: test
run: |
  cd backend
  npm ci
  npm test
```

**Python type checks with mypy** (not run by default)
```yaml
name: Type check (mypy)
phase: test
run: |
  python3 -m venv "$RUNNER_TEMP/mypy-venv"
  "$RUNNER_TEMP/mypy-venv/bin/pip" install -q mypy -r requirements.txt
  "$RUNNER_TEMP/mypy-venv/bin/mypy" .
```

**Database migrations: Django**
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

**Database migrations: Prisma (Node.js)**
```yaml
name: Migrate API database
phase: pre-deploy
secrets: [STAGING_DATABASE_URL]
run: |
  cd api
  npm ci
  DATABASE_URL="$STAGING_DATABASE_URL" npx prisma migrate deploy
```

**Several backends, one after the other.** Use one file for each. The second names the first:
```bash
dokstage add migrate-api
dokstage add migrate-worker --after=migrate-api
```
Give each file its own secret (`STAGING_API_DATABASE_URL`, `STAGING_WORKER_DATABASE_URL`) and its own `cd`. If the first fails, the second does not run and nothing is deployed.

**Smoke test after the health check**
```yaml
name: API smoke test
phase: post-deploy
run: |
  curl --fail --silent --show-error https://staging.example.com/api/version
```

**End-to-end tests against a throwaway stack**
```yaml
name: End-to-end tests
phase: test
run: |
  trap 'docker compose -f docker-compose.test.yml -p "e2e-$GITHUB_RUN_ID" down -v' EXIT
  docker compose -f docker-compose.test.yml -p "e2e-$GITHUB_RUN_ID" up -d --build
  curl --fail --silent --retry 30 --retry-delay 2 --retry-all-errors http://localhost:8099 > /dev/null
  npm run test:e2e
```
`docker-compose.test.yml` and port `8099` are your own. The `trap` comes first, so the stack is removed even if `up` fails partway.

## Rules, limits and cautions

- Steps are shell commands. A GitHub `uses:` action cannot go in a step file.
- Each step runs once per push, from the repository root.
- Every step must pass. `required: false` is no longer accepted.
- Migrations run **from the CI runner**. The runner must be able to reach the staging database. If the database is only reachable inside Dokploy, a `pre-deploy` migration will not work from a GitHub-hosted runner.
- Because migrations run before the deploy, the previous version of your app briefly runs against the migrated schema. Write backward-compatible migrations.
- A migration can run again: when you re-run a job, or on the next push after a failed deploy. Use a migration tool that records what it has applied, so a second run changes nothing.
- The step runner receives all repository secrets and gives each step only the ones it lists. They are masked in logs, but treat step files as trusted code and review changes to them like any code that can deploy.
