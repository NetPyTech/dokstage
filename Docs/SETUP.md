# Dokstage settings reference: secrets, variables, scanners and troubleshooting

Look things up here: the commands, every GitHub secret and variable, how `SCAN_MODE` changes the scanners, rotating the Dokploy API key, and fixes for common problems.

This page is a **reference**. To set Dokstage up for the first time, follow the step-by-step [README](../README.md); for runners (including several repositories on one VM) see the [Runner guide](RUNNER.md).

## What you get

Pushing to your staging branch runs: config check, secrets scan (Gitleaks and TruffleHog), dependency scan (OSV-Scanner), Semgrep report and SAST, Docker/IaC scan (Trivy), workflow security (zizmor), your lint, typecheck and build, your `test` steps, your `pre-deploy` steps (migrations), a Dokploy deploy that **waits until Dokploy reports done or error**, a health check, your `post-deploy` steps, and an email. See [PIPELINE.md](PIPELINE.md) for each stage. Tests are not part of the default pipeline; add them with `dokstage add test` ([STEPS.md](STEPS.md)).

## Commands you will use

| Command | Notes |
|---|---|
| `dokstage init` | Run it from the **repository root**: GitHub only reads workflows from the root's `.github/workflows`, so `init` refuses to run from a subfolder. Flags: `--yes` (answers from environment variables), `--dry-run`, `--force`, `--skip-github`, `--skip-runner-check`. It stops before writing anything if `gh` is missing or logged out, there is no `origin` remote, or a Dokploy application is not found. |
| `dokstage doctor` | Checks secrets, variables (including org-level ones shared with the repo), Dokploy access, the runner and step files. `--skip-runner-check` skips the runner-online check (use it for a larger GitHub-hosted runner label, which is not a self-hosted runner). `--on-runner` also checks Docker for the user running the command; because doctor can only check the machine it runs on, it must run where `gh` is logged in and your repository is cloned. To check Docker for the runner user on a bare VM, run `sudo -iu github-runner docker info` instead. |
| `dokstage dokploy apps` / `find <text>` / `id <project> <app> [environment]` | Look up application IDs. If an app name exists in several Dokploy environments, pass the environment: Dokstage never guesses (set `DOKPLOY_ENVIRONMENT` for `init --yes`). |
| `dokstage upgrade` | Refresh the generated files; never touches `.dokstage/steps/`. |

Unknown flags are rejected, so a typo such as `--dryrun` can never run a real `init`.

## Secrets and variables

Set by `init` through `gh`, or by hand under **Settings → Secrets and variables → Actions**. The workflow contains no values.

| Name | Kind | Meaning |
|---|---|---|
| `DOKPLOY_URL` | secret | Dokploy base URL (`https://`; a plain `http://` URL sends the API key unencrypted and triggers a warning) |
| `DOKPLOY_API_KEY` | secret | Dokploy API key (sent as `x-api-key`) |
| `DOKPLOY_APPLICATION_ID` | secret | from `dokstage dokploy id <project> <app>` |
| `MAIL_PROVIDER` | variable | optional: `resend`, `gmail`, `smtp` or `none`; unset means no email (or Resend, if only `RESEND_API_KEY` is set) |
| `MAIL_FROM` | secret | sender address for the report |
| `MAIL_TO` | secret | recipients, comma separated |
| `RESEND_API_KEY` | secret | provider `resend`: the Resend API key |
| `SMTP_HOST` | variable | provider `smtp`: the mail server |
| `SMTP_PORT` | variable | provider `smtp`: default 587 (STARTTLS); 465 = TLS from the start |
| `SMTP_USER` | secret | providers `gmail` (your address) and `smtp` (optional login) |
| `SMTP_PASSWORD` | secret | providers `gmail` (Google app password) and `smtp` (optional login) |
| `RESEND_TO_EMAILS` | secret | older name for `MAIL_TO`; still read |
| `RESEND_FROM_EMAIL` | secret | older name for `MAIL_FROM`; still read |
| `STAGING_BRANCH` | variable | branch that deploys (default `staging`) |
| `STAGING_RUNNER` | variable | runner **label**; unset means `ubuntu-latest` |
| `HEALTH_URL` | variable | URL probed after deploy; must return 2xx |
| `DOKPLOY_APPS` | variable | [several apps in one repo](#several-applications-in-one-repo): JSON list of `{name, id, dir, health}`, written by `init`; replaces `DOKPLOY_APPLICATION_ID` and `HEALTH_URL` |
| `SCAN_MODE` | variable | `warn` (default) or `block` |
| `DEPLOY_TIMEOUT_MINUTES` | variable | optional, default 15; must be a positive number; keep it well below the job's 60-minute limit (with several apps it applies to each one) |

The workflow runs on every push; a small `gate` job compares the full ref with `refs/heads/<STAGING_BRANCH>` (GitHub does not allow variables in the `on:` trigger). On other branches the `staging` job shows as skipped, and an unset `STAGING_BRANCH` fails the gate with a message. A missing required value fails the first stage and names it.

## Several applications in one repo

One repository often holds several Dokploy applications of the same project: a frontend, a backend, a microservice. Give all their names, comma separated:

```
Dokploy application name: backend, frontend, microservice
```

Each name must exist in the project you gave. Turn **Auto Deploy off for every one of them** in Dokploy, or Dokploy deploys it before the checks have run. A comma that is part of a name is written `\,`.

`init` then asks two things for each application:

| Question | Answer |
|---|---|
| Folder in this repo | Where that app's code is, for example `backend` or `apps/web`. `.` means the whole repo. The default is a folder with the app's name, if there is one |
| Health URL | A URL that answers 2xx when the app is healthy, or `none` for a background service. A blank answer is not accepted, so a check is never skipped by accident |

Without questions (`--yes`), set `APP_DIR_<NAME>` (optional) and `HEALTH_URL_<NAME>` (a URL or `none`) for every app, with the name in capitals and other characters as `_`:

```bash
export DOKPLOY_APP=backend,frontend,worker-1
export HEALTH_URL_BACKEND=https://api.staging.example.com/health
export HEALTH_URL_FRONTEND=https://staging.example.com/
export HEALTH_URL_WORKER_1=none
dokstage init --yes
```

All applications come from one Dokploy environment. If a name exists in more than one, `init` asks which environment (or reads `DOKPLOY_ENVIRONMENT`) and looks every app up in it. Names that resolve to different environments are refused.

The application IDs are stored in `DOKPLOY_APPS`, a variable, so unlike `DOKPLOY_APPLICATION_ID` they are not masked in job logs. An ID cannot be used without the API key, but in a public repository anyone can read it in the logs.

### What happens on each push

- The scans run once, over the whole repository.
- Lint, typecheck and build run at the root and then in each app's folder. A folder listed as a root workspace is not installed twice. A folder with nothing to check gets a warning.
- Your [step files](STEPS.md) run from the repository root, once per push, not once per app. Use `cd backend` inside a step for one app.
- The apps deploy **one at a time, in the order you listed them**, so put the backend first. The first failed deploy stops the rest.
- When all have deployed, every app with a health URL is checked, including after one of them fails.
- The email has one line per app: `deployed`, `failed`, `skipped` or `unfinished`, and `healthy` or `unhealthy`.

### Limits

- Every push redeploys every app, also one whose code did not change.
- There is no rollback. Apps deployed before a failure stay deployed, and their health is not checked in that run.
- Health checks run after all deploys, so an unhealthy app does not stop the next one from deploying.
- `DEPLOY_TIMEOUT_MINUTES` applies to each app, and the whole job is limited to 60 minutes.
- Only Dokploy applications, not Compose services.

### Changing the list

Run `dokstage init` again with the full list. It offers the saved names, folders and health URLs as defaults. To go back to one application, give one name: the list is removed and you are asked for `HEALTH_URL` again.

**If Dokstage is already installed in the repo** and was set up for one app, run `dokstage upgrade` first, then `dokstage init`, then commit and push. `init` refuses to save a list while the installed pipeline is too old to read it. Moving from one app to several removes `HEALTH_URL` and `DOKPLOY_APPLICATION_ID`, so commit and push the upgraded files right away.

## Scanners and `SCAN_MODE`

| Stage | Tool | `warn` (default) | `block` |
|---|---|---|---|
| Secrets | Gitleaks (history) and TruffleHog (verified only) | blocks | blocks |
| Workflow files | zizmor | blocks | blocks |
| Dependencies | OSV-Scanner | reports | fails on any finding |
| Code | Semgrep `p/default`, ERROR severity (WARNING/INFO listed in a separate report stage) | reports | fails |
| Dockerfile, compose, IaC | Trivy `config`, HIGH and CRITICAL | reports | fails |

Roll out with `warn`, fix or allowlist what you find, then run `gh variable set SCAN_MODE --body block`. A scanner stage can fail two ways: **findings** follow `SCAN_MODE`; **the tool failed to run** (Docker missing or unable to pull the image, a crash, a rejected flag) always fails the stage, so a broken scanner never looks like a clean scan. OSV-Scanner exiting 128 means "no lockfiles, nothing to scan" and passes. Actions are pinned to commit SHAs and images to digests (`templates/versions.json`); never pin Trivy to 0.69.4, which was compromised in March 2026.

Lint, typecheck and build use what the repo defines: dependencies are installed with the project's package manager (pnpm or yarn through corepack, otherwise npm), then `npm run lint`, the project's own `node_modules/.bin/tsc`, and `npm run build`; Python projects get ruff. With no lint script it falls back to a pinned oxlint (Node) or ruff. If `tsconfig.json` exists but TypeScript is not installed, the typecheck is skipped with a warning (it never runs `npx tsc`). mypy is not run by default; add it as a `test` step.

## Steps: tests, migrations, anything else

`dokstage add test|migrate|seed|e2e|smoke|<name>` creates `.dokstage/steps/<name>.yml`; edit `run:` and commit. Phases: `test` (before deploy), `pre-deploy` (right before it), `post-deploy` (after the health check). Full format, limits and examples: [STEPS.md](STEPS.md). Two cautions: migrations run **from the CI runner**, so it must reach your staging database; and all repository secrets exist in the step-runner process (a step only receives the ones it declares), so treat step files as trusted code.

## Rotating the Dokploy API key

Create a new key in Dokploy and save it with `gh secret set DOKPLOY_API_KEY`, then delete the old key in Dokploy. (Running `dokstage init` again also works, but it only pre-fills the GitHub variables; you enter the Dokploy values again.) If a key was ever committed to git, rotate it and purge it from history; deleting the file is not enough.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Missing X` in the first stage | Set that secret or variable (tables above) |
| The `gate` job fails | `STAGING_BRANCH` is unset |
| `staging` job skipped | You pushed a branch other than `STAGING_BRANCH`; expected |
| "Waiting for a runner to pick up this job" | No online runner has the label in `STAGING_RUNNER`. A runner name is not a label; see [RUNNER.md](RUNNER.md) |
| `installed pipeline is older and cannot deploy several applications` | Run `dokstage upgrade`, then `dokstage init` again |
| `give a health URL or "none"` | With several apps each needs an answer; `none` skips the check for that app |
| Lint or build cannot find modules in an app folder | The folder is not in the root workspace and cannot install on its own: list it under `workspaces` (pnpm: `packages` in `pnpm-workspace.yaml`), or commit a lockfile in it |
| Deploy stage times out | Raise `DEPLOY_TIMEOUT_MINUTES`; the run waits only for a deployment created after it triggered, so an old successful deploy never counts |
| `DEPLOY_TIMEOUT_MINUTES must be a positive number` | Use minutes such as `20`, not `20m` |
| `run is empty` or a `file:line` error | Fix the named step file; `dokstage steps` lists them |
| Scanner stage fails with "the tool failed to run" | Docker is missing or cannot pull the image, or the tool rejected a flag; read the stage log. This is not a finding |
| `fatal: No url found for submodule path 'X'` during checkout | A nested repository was committed by accident (a gitlink with no `.gitmodules` entry): `git rm --cached -- X` and add it to `.gitignore` |
| No email, no failure | Email is skipped unless `MAIL_PROVIDER` (or an old `RESEND_API_KEY`) is set and the settings for that provider are complete; a send error or a missing setting is a `::warning::` in the Notify step, not a failure. Gmail: use an app password, not your normal password |
