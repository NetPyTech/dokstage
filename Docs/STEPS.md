# Step files: add tests and database migrations to the Dokstage pipeline

Steps let a repository add its own checks and tasks, such as tests, database migrations and seeding, without editing the workflow. The pipeline reads every file in `.dokstage/steps/` at run time. This page covers creating a step, the three phases, the file format, examples and limits.

## Creating a step

```bash
dokstage add test          # .dokstage/steps/test.yml
dokstage add migrate
dokstage add seed
dokstage add e2e
dokstage add smoke
dokstage add anything-else
```

`add` writes a starting file, suggests a command for your stack as a **comment**, and refuses to overwrite an existing file. You edit the `run:` section and commit the file. `dokstage steps` shows what will run and in what order.

Step names are lowercase letters, digits and dashes, starting with a letter or digit (`db-migrate2` is fine, `../x`, `Test` and `a b` are rejected).

## Phases

The phase is stored in the file, so it is easy to see and change. `add` picks it from the name:

| Name | Phase | When it runs | On failure |
|---|---|---|---|
| `test`, `e2e` | `test` | before the deploy | stops the run |
| `migrate` | `pre-deploy` | immediately before the Dokploy deploy | stops the run, nothing is deployed |
| `seed`, `smoke` | `post-deploy` | after the health check | marks the run failed; the deploy is not undone |
| anything else | `test` | before the deploy | stops the run |

Steps run from the repository root, once per push. In a repository with [several applications](SETUP.md#several-applications-in-one-repo), `cd` into the app's folder first, for example `cd backend && npm test`.

Within a phase, steps run in filename order. Across phases the order is always `test`, `pre-deploy`, `post-deploy`.

## File format

```yaml
name: Database migrations          # optional, defaults to the file name
phase: pre-deploy                  # test | pre-deploy | post-deploy (required)
required: true                     # optional, default true
secrets: [STAGING_DATABASE_URL]    # optional, names of repository secrets this step needs
run: |
  # detected: alembic.ini
  alembic upgrade head
```

| Field | Rules |
|---|---|
| `name` | free text for logs and `dokstage steps` |
| `phase` | required; one of the three phases |
| `required` | `true` stops the run on failure; `false` reports a warning and continues |
| `secrets` | list of names like `[A, B]`. Only these are exported to the step; each must exist as a repository secret or the step fails naming the missing one |
| `run` | required; shell commands run with `bash -eo pipefail`. A `run` that contains only blank lines and comments is rejected as `run is empty` |

### Errors you get instead of silent surprises

- An **unknown key** (for example the typo `secerts:`) is an error naming `file:line` and the allowed keys (`name`, `phase`, `required`, `secrets`, `run`); it is never ignored.
- A **trailing comment** after a value (`required: true # note`) is fine; `#` inside quotes is kept.
- **CRLF** (Windows) line endings and upper-case `.YML` extensions work.
- A **tab** in the indentation of a `run:` block is rejected with `file:line` (use spaces). Block styles other than plain `|` (such as `|-` or `>`) are rejected too.

### Supported YAML

Only a small subset is accepted, so mistakes are caught instead of misread: `key: value`, `true` / `false`, `[a, b]` lists, `key: |` block text, and `#` comment lines. Nested maps, tabs and duplicate keys are errors reported as `file:line`.

## Why an unedited step fails

A freshly generated step has only comments in `run:`. The pipeline refuses to run it (`run is empty`), and `dokstage steps` and `dokstage doctor` report it. This is deliberate: an unfinished step must never look like a passing one.

## Examples

**Unit tests**
```yaml
phase: test
run: |
  npm test
```

**Migrations (Python)**
```yaml
name: Migrate staging database
phase: pre-deploy
secrets: [STAGING_DATABASE_URL]
run: |
  pip install -r requirements.txt
  DATABASE_URL="$STAGING_DATABASE_URL" alembic upgrade head
```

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

**Optional check that must not block**
```yaml
name: Bundle size report
phase: test
required: false
run: |
  npm run report:size
```

## Limits and cautions

- Steps are shell commands. A GitHub `uses:` action cannot go in a step file.
- Migrations run **from the CI runner**. The runner must be able to reach the staging database; if it is only reachable inside Dokploy, a `pre-deploy` migration will not work from a GitHub-hosted runner.
- The step runner receives all repository secrets and exposes only the declared ones to each step. They are masked in logs, but treat step files as trusted code and review changes to them like any code that can deploy.
- Because migrations run before the deploy, the previous version of your app briefly runs against the migrated schema. Write backward-compatible migrations.
- To run one phase by hand for debugging: `DOKSTAGE_SECRETS='{"NAME":"value"}' node .dokstage/run-steps.mjs --phase=test`.
