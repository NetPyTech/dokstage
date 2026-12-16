# Dokstage settings reference: secrets, variables and scanners

This page is a **reference** for anyone who runs or maintains the Dokstage pipeline: the commands, every GitHub secret and variable, the values `dokstage init` reads, what blocks a deploy, and how to rotate the Dokploy API key. To set Dokstage up for the first time, follow the step-by-step [README](../README.md); for runners (including several repositories on one VM) see the [self-hosted runner guide](RUNNER.md). Error messages and their fixes are in the [troubleshooting guide](TROUBLESHOOTING.md).

## What the staging pipeline does

Pushing to your staging branch runs: config check, then **every check even if one fails** (Gitleaks, TruffleHog, OSV-Scanner, Semgrep, Trivy, zizmor, your lint, typecheck and build, your `test` steps). Only when all passed: your `pre-deploy` steps (migrations), a Dokploy deploy that **waits until Dokploy reports done or error**, a health check, your `post-deploy` steps. An email lists every result. See [how each pipeline stage works](PIPELINE.md); add steps with `dokstage add` ([custom steps guide](STEPS.md)).

## Commands you will use

| Command | Notes |
|---|---|
| `dokstage init` | Run it from the **repository root**: GitHub only reads workflows from the root's `.github/workflows`, so `init` refuses to run from a subfolder. Flags: `--yes` takes every answer from environment variables and asks nothing; `--dry-run` lists the files, secrets and variables it would write, then stops before contacting Dokploy (nothing is changed); `--force` overwrites existing pipeline files (normally use `dokstage upgrade` instead); `--skip-github` writes the files but sets no GitHub secrets or variables, and prints the `DOKPLOY_APPLICATION_ID` (one app) or `DOKPLOY_APPS` value (several) to set by hand; `--skip-runner-check` saves the runner label without checking that a registered runner has it. It stops before writing anything if `gh` is missing or logged out, there is no `origin` remote, the runner label matches no runner, or a Dokploy application is not found. |
| `dokstage doctor` | Checks secrets, variables (including org-level ones shared with the repo), Dokploy access, the runner, step files, and that the installed files match this CLI's version. `--skip-runner-check` skips the runner-online check (use it for a larger GitHub-hosted runner label, which is not a self-hosted runner). `--on-runner` also checks Docker for the user running the command; because doctor can only check the machine it runs on, it must run where `gh` is logged in and your repository is cloned. To check Docker for the runner user on a bare VM, run `sudo -iu github-runner docker info` instead. |
| `dokstage dokploy apps` / `find <text>` / `id <project> <app> [environment]` | Look up application IDs. If an app name exists in several Dokploy environments, pass the environment: Dokstage never guesses (set `DOKPLOY_ENVIRONMENT` for `init --yes`). |
| `dokstage upgrade` | Refresh the generated files; never touches `.dokstage/steps/`. Refuses to downgrade files newer than the CLI unless `--force`, and lists `.dokstage/` files no longer shipped (it does not delete them). See [how to upgrade Dokstage](UPGRADING.md). |
| `dokstage skill` | Install the dokstage skill for coding agents: copies it to `~/.agents/skills/dokstage/` (Codex, Cursor, Copilot, Gemini CLI, OpenCode and others) and `~/.claude/skills/dokstage/` (Claude Code). Run it again after updating Dokstage. |
| `dokstage add <name>` / `move <name>` / `steps` | Create a step, change where it runs (`--after=<where>` skips the question), and show the whole pipeline. |

Unknown flags are rejected, so a typo such as `--dryrun` can never run a real `init`.

**Easy to get wrong in `init`:** give the Dokploy URL **with its port** (`http://<server-ip>:3000` if you reach it by IP), give the runner's **label, not its name** ([Runner name or label?](RUNNER.md#runner-name-or-label)), and turn **Auto Deploy off** for the application in Dokploy, or Dokploy deploys before the checks have run.

## Secrets and variables

Set by `init` through `gh`, or by hand under **Settings → Secrets and variables → Actions**. The workflow contains no values. To add or change values for your own steps (a database URL, say), see [Environment variables and secrets](STEPS.md#environment-variables-and-secrets); what your app reads goes in Dokploy.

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
| `HEALTH_URL` | variable | URL probed after deploy; must return 2xx (it is tried 30 times, 2 seconds apart) |
| `DOKPLOY_APPS` | variable | [several apps in one repo](#several-applications-in-one-repo): JSON list of `{name, id, dir, health}`, written by `init`; replaces `DOKPLOY_APPLICATION_ID` and `HEALTH_URL` |
| `DEPLOY_TIMEOUT_MINUTES` | variable | optional, default 15; must be a positive number; keep it well below the job's 60-minute limit (with several apps it applies to each one) |

The workflow runs on every push; a small `gate` job compares the full ref with `refs/heads/<STAGING_BRANCH>` (GitHub does not allow variables in the `on:` trigger). On other branches the `staging` job shows as skipped, and an unset `STAGING_BRANCH` fails the gate with a message. A missing required value fails the first stage and names it.

## Every value init reads

`init` asks for these. Set one as an environment variable before running `init` and it becomes the default answer. With `--yes` nothing is asked. **Always set** `DOKPLOY_URL`, `DOKPLOY_API_KEY` and `DOKPLOY_PROJECT` (secrets cannot be read back, and the project is not saved), plus `DOKPLOY_APP` for a single application. **On the first run also set** `HEALTH_URL` (one app), or `DOKPLOY_APP` with `HEALTH_URL_<NAME>` for each app (several). **On a re-run**, saved variables are reused: `HEALTH_URL`, `STAGING_BRANCH`, `STAGING_RUNNER`, and the list of several apps with their folders and health URLs.

`init` never sets `DEPLOY_TIMEOUT_MINUTES` (default 15); set it yourself when deploys take longer: `gh variable set DEPLOY_TIMEOUT_MINUTES --body 20`.

| Environment variable | Needed | Saved in GitHub as | Default | Notes |
|---|---|---|---|---|
| `DOKPLOY_URL`, `DOKPLOY_API_KEY` | yes | secrets | | the URL with its port if it has one (`http://<server-ip>:3000`); the key from Dokploy: Settings → Profile → API/CLI |
| `DOKPLOY_PROJECT`, `DOKPLOY_ENVIRONMENT` | the project: yes; the environment: only when an app name is in several Dokploy environments | not saved (used to find the app) | | exactly as in Dokploy; `init` never guesses the environment |
| `DOKPLOY_APP` | yes | secret `DOKPLOY_APPLICATION_ID` (one app) or variable `DOKPLOY_APPS` (several) | | several apps: comma separated; a comma inside a name is `\,` |
| `HEALTH_URL` | one app only | variable | | must answer 2xx |
| `STAGING_BRANCH`, `STAGING_RUNNER` | no | variables | `staging`, `ubuntu-latest` | the runner **label**, not its name; with `--yes` and not set, an org-level variable of the same name is kept, not overwritten |
| `APP_DIR_<NAME>`, `HEALTH_URL_<NAME>` | several apps; the health URL is always required (a URL or `none`) | part of `DOKPLOY_APPS` | folder: one with the app's name, else `.` | `<NAME>`: the app name in capitals, other characters as `_` (`worker-1` → `WORKER_1`); health: a URL or `none` |
| `MAIL_PROVIDER` | no | variable | `resend` if only `RESEND_API_KEY` is set and no other provider is saved | `resend`, `gmail`, `smtp` or `none`; unset leaves email as it is |
| `RESEND_API_KEY`, `MAIL_FROM`, `MAIL_TO`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | only what the chosen service needs ([email setup for each service](EMAIL.md)) | `SMTP_HOST`, `SMTP_PORT`: variables; the rest: secrets | `SMTP_PORT` 587; `gmail` sends from the `SMTP_USER` address | `RESEND_FROM_EMAIL` and `RESEND_TO_EMAILS`: older names for `MAIL_FROM` and `MAIL_TO`, read for `resend` only |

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
- When all have deployed, every app with a health URL is checked, even if an earlier app's health check fails.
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

## Scanners: what blocks a deploy

Every finding at the level shown below blocks the deploy. To accept one, record it in the repository:

| Stage | Tool | Ignore a finding with |
|---|---|---|
| Secrets | Gitleaks (history), TruffleHog (verified only) | `.gitleaks.toml` or `.gitleaksignore`; `.trufflehogignore` (paths) |
| Workflow files | zizmor | a `# zizmor: ignore[rule]` comment |
| Dependencies | OSV-Scanner, any vulnerability | `osv-scanner.toml` next to the lockfile |
| Code | Semgrep `p/default`, ERROR severity (WARNING/INFO are only listed, and a crash of that report does not block) | a `# nosemgrep` comment or `.semgrepignore` |
| Dockerfile, compose, IaC | Trivy `config`, HIGH and CRITICAL | `.trivyignore` |

A scanner whose **tool failed to run** (Docker missing or unable to pull the image, a crash, a rejected flag) also fails, and the log says it is not a scan result. OSV-Scanner exiting 128 means "no lockfiles, nothing to scan" and passes. Every action is pinned to a commit SHA and every scanner image to a digest in the generated workflow, so a moved tag cannot change what runs ([why pins matter](ARCHITECTURE.md#security-model-secrets-pinning-and-trust)).

Lint, typecheck and build use what the repo defines: dependencies are installed with the project's package manager (pnpm or yarn through corepack, otherwise npm), then `npm run lint`, the project's own `node_modules/.bin/tsc`, and `npm run build` (with Yarn Plug'n'Play, `corepack yarn run` instead); Python projects get ruff. With no lint script it falls back to a pinned oxlint (Node) or ruff. If `tsconfig.json` exists but TypeScript is not installed, the typecheck is skipped with a warning (it never runs `npx tsc`). mypy is not run by default; add it as a `test` step.

## Steps: tests, migrations, anything else

`dokstage add test|migrate|seed|e2e|smoke|<name>` creates `.dokstage/steps/<name>.yml`; edit `run:` and commit. Positions, format, limits and examples: [custom steps guide](STEPS.md). Two cautions: migrations run **from the CI runner**, so it must reach your staging database; and all repository secrets exist in the step-runner process (a step only receives the ones it declares), so treat step files as trusted code.

## Rotating the Dokploy API key

Create a new key in Dokploy and save it with `gh secret set DOKPLOY_API_KEY`, then delete the old key in Dokploy. (Running `dokstage init` again also works, but it only pre-fills the GitHub variables; you enter the Dokploy values again.) If a key was ever committed to git, rotate it and purge it from history; deleting the file is not enough.

## Troubleshooting

Symptoms and fixes, in the order you meet them: [Dokstage troubleshooting guide](TROUBLESHOOTING.md).
