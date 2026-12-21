# GitHub Actions staging pipeline for Dokploy: every Dokstage stage explained

Dokstage installs one GitHub Actions workflow, `.github/workflows/dokstage-staging.yml`. On every push to your staging branch it checks the code, deploys it to Dokploy, checks that the app answers, and emails you the result. This page walks through that pipeline in the order it runs. For each stage it says what the stage does, what makes it fail, and how to fix it.

To set the pipeline up, follow the [step-by-step setup guide](../README.md). For every setting the pipeline reads, see the [settings reference](SETUP.md).

**Words used on this page**

- A **stage** is one built-in part of the pipeline, such as "Health check". Each stage passes or fails, and each one appears by name in the log and the email.
- A **step** is a stage you add yourself with `dokstage add`, such as a test run or a database migration. See [custom CI steps](STEPS.md).
- A **check** is a stage that only looks at the code and changes nothing: the scans, lint and build, and your `test` steps.
- A **finding** is a problem that a scanner reports, such as a leaked key or a vulnerable package.

## Contents

- [The pipeline at a glance](#the-pipeline-at-a-glance)
- [What starts a run: triggers and the branch gate](#what-starts-a-run-triggers-and-the-branch-gate)
- [Config check](#config-check)
- [Secret scanning: Gitleaks and TruffleHog](#secret-scanning-gitleaks-and-trufflehog)
- [Security scans: dependencies, code, Docker and workflows](#security-scans-dependencies-code-docker-and-workflows)
- [Lint, typecheck and build](#lint-typecheck-and-build)
- [Pre-deploy steps: database migrations before deploy](#pre-deploy-steps-database-migrations-before-deploy)
- [Deploy to Dokploy and wait for the result](#deploy-to-dokploy-and-wait-for-the-result)
- [Health check after deploy](#health-check-after-deploy)
- [Post-deploy steps](#post-deploy-steps)
- [Email notifications](#email-notifications)
- [Stage log and secret redaction](#stage-log-and-secret-redaction)
- [Updating pinned versions (maintainers)](#updating-pinned-versions)
- [Verified against a live pipeline](#verified-against-a-live-pipeline)
- [Known gaps](#known-gaps)

## The pipeline at a glance

The pipeline has two parts. First come the checks. They **all run even when one fails**, so one push reports every problem at once. Then come the stages that change something: migrations, the deploy and what follows it. They run **only when everything before them passed**.

The one exception is the config check. If it fails, nothing else runs.

| # | Stage | Runs when | Fails the run when |
|---|---|---|---|
| 1 | [Config check](#config-check) | always | a setting is missing or invalid, or a step file is broken |
| | your steps `after: config-check` | the config check passed | a step fails |
| 2 | [Secrets scan (Gitleaks)](#gitleaks-secret-scanning-of-the-whole-git-history) | the config check passed | any finding |
| 3 | [Secrets scan (TruffleHog)](#trufflehog-verified-secret-scanning) | the config check passed | a verified, live secret |
| | your steps `after: secrets-scan` | the config check passed | a step fails |
| 4 | [Dependency scan (OSV-Scanner)](#osv-scanner-dependency-scan) | the config check passed | any known vulnerability |
| 5 | [Semgrep report (WARNING/INFO, not blocking)](#semgrep-static-analysis-sast-and-the-semgrep-report) | the config check passed | never (a Semgrep crash is marked failed in the email, but does not block the deploy) |
| 6 | [SAST (Semgrep)](#semgrep-static-analysis-sast-and-the-semgrep-report) | the config check passed | any ERROR severity finding |
| 7 | [Docker/IaC scan (Trivy)](#trivy-dockerfile-and-iac-scan) | the config check passed | any HIGH or CRITICAL finding |
| 8 | [Workflow security (zizmor)](#zizmor-workflow-security-scan) | the config check passed | any finding |
| | your steps `after: security-scans` | the config check passed | a step fails |
| 9 | [Lint, typecheck and build](#lint-typecheck-and-build) | the config check passed | any lint, typecheck, install or build command fails |
| | your steps `after: lint-build` | the config check passed | a step fails |
| 10 | your steps `after: checks` ([pre-deploy](#pre-deploy-steps-database-migrations-before-deploy)) | everything before passed | a step fails; nothing is deployed |
| 11 | [Dokploy deploy](#deploy-to-dokploy-and-wait-for-the-result) | everything before passed | the deployment ends `error` or `cancelled`, or times out |
| | your steps `after: deploy` | everything before passed | a step fails |
| 12 | [Health check](#health-check-after-deploy) | everything before passed | the app is not healthy in time |
| | your steps `after: health-check` ([post-deploy](#post-deploy-steps)) | everything before passed | a step fails (the deploy is not undone) |
| 13 | [Notify](#email-notifications) | always, even after a failure or a cancel | never (a send error is only a warning) |

In the workflow file, the checks carry `if: ${{ !cancelled() && steps.config.outcome == 'success' }}`. The later stages carry no `if:`, so GitHub skips them after any failure. A row with no number is a place where your own [custom CI steps](STEPS.md#where-a-step-runs) can run. If you have no steps there, the row does nothing.

Before the config check, the workflow copies `.dokstage/` to `$RUNNER_TEMP/dokstage-runtime`. Every later stage runs the Dokstage scripts and your step files from that copy, so a dependency installed during lint and build cannot change them ([why](ARCHITECTURE.md#security-model-secrets-pinning-and-trust)). The copy is made fresh on every run, so you still edit your steps in `.dokstage/steps/`. It runs even when an earlier step failed or the run was cancelled (`if: always()`), so Notify can still find its script. It is not a stage and does not appear in the email.

You cannot switch a built-in stage off. To accept a scanner finding, record it in that scanner's ignore file instead: see [what blocks a deploy](SETUP.md#scanners-what-blocks-a-deploy).

## What starts a run: triggers and the branch gate

The workflow starts on **every push** to any branch, and when you start it by hand (**Actions → Dokstage pipeline → Run workflow**, which is GitHub's `workflow_dispatch` trigger). The workflow has two jobs:

1. **`gate`** runs on the same runner as `staging` (below) and takes a few seconds. So with a self-hosted runner, no job uses GitHub-hosted minutes; a push to any branch then waits while that runner is busy or offline. It compares the full Git ref of the push with `refs/heads/<STAGING_BRANCH>`. Only a push to the staging branch goes on. A push to any other branch stops here, with no scan and no deploy. A **tag** with the same name as the branch does not deploy either, because a tag's ref starts with `refs/tags/`.
2. **`staging`** runs only when the gate says so. It runs on the runner named in the `STAGING_RUNNER` variable, or on `ubuntu-latest` when that is unset. It has a 60-minute time limit, and it reads your repository with read-only permissions (`contents: read`).

**The gate fails when `STAGING_BRANCH` is unset.** Every push then shows a red X with the message "Repository variable STAGING_BRANCH is not set". Fix: run `dokstage init`, or set the variable under **Settings → Secrets and variables → Actions → Variables**.

**Before the first stage**, the `staging` job checks out the full Git history (Gitleaks needs it) without saving the GitHub token in the checkout, and installs Node.js 22. If either fails, no stage runs. The email still goes out when the checkout worked and Node.js is on the runner; otherwise the log only shows a warning.

**Several pushes in a row.** A deploy that is running is never cancelled (`cancel-in-progress: false`). While it runs, GitHub keeps only the newest push waiting: there is one waiting run per branch, in the concurrency group `dokstage-<ref>`. A waiting run that a newer push replaces is cancelled before it starts, and it sends no email. The newest run scans and deploys everything up to its commit, so the earlier commits are still covered, and it sends the report.

## Config check

The config check is the first stage. It makes sure the pipeline has what it needs **before** any scan runs, so a missing setting costs seconds, not a full run.

**What it checks**

- The variable `STAGING_BRANCH` is set.
- The secrets `DOKPLOY_URL` and `DOKPLOY_API_KEY` are set, and `DOKPLOY_URL` is a full `http://` or `https://` URL.
- With one application: the variable `HEALTH_URL` (a full `http://` or `https://` URL) and the secret `DOKPLOY_APPLICATION_ID` are set.
- With [several applications](SETUP.md#several-applications-in-one-repo): the variable `DOKPLOY_APPS` is a valid list. `HEALTH_URL` and `DOKPLOY_APPLICATION_ID` are not needed.
- `DEPLOY_TIMEOUT_MINUTES`, if set, is a positive number of minutes.
- Every file in `.dokstage/steps/` is a valid [step file](STEPS.md#the-step-file-format).

**What fails it:** any of the above. Every problem is named in the log and the email, for example `Missing HEALTH_URL - repository variable; URL probed after deploy`. Nothing else runs.

**Warnings that do not fail it**

- `DOKPLOY_URL` uses `http://`, so the API key travels unencrypted.
- The deploy alone could take 45 minutes or more: `DEPLOY_TIMEOUT_MINUTES` (15 by default) times the number of apps. The whole job stops at 60 minutes.

**How to fix it:** set the missing value with `dokstage init`, or with `gh secret set` / `gh variable set` (see the [settings reference](SETUP.md#secrets-and-variables)). For a step file error, open the file at the `file:line` shown. `dokstage doctor` runs most of the same checks on your computer.

The config check also clears the stage records of an earlier run, so a self-hosted runner never emails old results.

## Secret scanning: Gitleaks and TruffleHog

Two tools look for passwords, API keys and tokens committed to the repository. Both run in Docker. Like every scanner here, they see your files **read-only**, so a scanner running as root cannot leave files behind that break the next checkout on a self-hosted runner.

### Gitleaks secret scanning of the whole Git history

**What it does:** Gitleaks reads **every commit**, not only the latest files. It looks for credential patterns such as AWS keys, private keys and generic `password = ...` assignments. The command is `gitleaks git -v --redact --no-banner --exit-code 3 --config <built config> /repo`. `--redact` hides each secret in the output, while the rule, file and commit are still printed, so the log tells you what to fix.

**What fails it:** any finding. A leak in an old commit fails every run until you deal with it.

**How to fix it:**

1. Rotate the credential. Once it is in Git history, treat it as public.
2. Remove it from the code, and keep credentials in GitHub secrets or Dokploy instead.
3. For findings in old commits, rewrite history, or allowlist those commits as a stop-gap. Add a `.gitleaks.toml` at the repository root:

```toml
[extend]
useDefault = true

[allowlist]
description = "Historical findings; rotate the credentials, purge history, then delete this file"
commits = ["<full commit sha>", "<full commit sha>"]
```

New commits are still scanned. Delete the file once history is clean. For a single false alarm, use `.gitleaksignore` (see [what blocks a deploy](SETUP.md#scanners-what-blocks-a-deploy)).

#### The extra Gitleaks rule

The pipeline builds the Gitleaks config at run time (`gitleaks-config.mjs`). It takes your repository's own `.gitleaks.toml` (allowlists, custom rules), keeps Gitleaks' default rules, and adds one Dokstage rule: `dokstage-credential-assignment`.

- **It flags** a high-entropy value of 64 or more characters assigned to a name containing `key`, `secret`, `token`, `password`, `credential` or `auth`. That includes all-letter values and values containing common words, which Gitleaks' default generic rule skips.
- **Names it matches:** `api_key`, `*_key` (private, signing, encryption, access, master, app, hmac, jwt), `secret`, `token`, `password`, `credential` and `auth`, also `Authorization: Bearer ...`, `:=` and `['x-api-key'] = ...`.
- **What it ignores:** lines naming a certificate, hash, path, URL, public key or checksum are allowlisted. The entropy floor (4.3, a measure of how random the value looks) keeps ordinary long text out.
- **What still slips through:** hex keys and shorter all-letter keys.

### TruffleHog verified secret scanning

**What it does:** TruffleHog scans the files in the current checkout: `trufflehog filesystem /pwd --only-verified --no-update --fail`. With `--only-verified`, it reports a secret only after it has confirmed, against the provider, that the secret **still works**. To skip paths, list them in a `.trufflehogignore` file at the repository root.

**What fails it:** a verified, live secret.

**How to fix it:** revoke and rotate the secret at once, then remove it from the code. The `Raw result:` lines, which would print the live secret, are replaced with `[line hidden]` in the console and in the email (the stage runs with `--hide`). A private key printed over several lines is hidden down to its `-----END` line.

### Neither secret scanner is complete

Gitleaks scans every commit for credential patterns, including ones TruffleHog cannot verify live. TruffleHog reports only secrets it can confirm are valid. They complement each other, but **neither catches everything**.

Gitleaks' generic rule deliberately ignores values made of only letters (all-letter strings, with no digits). It also ignores matches containing common words, called "stopwords", such as `high` or `test`. In a live test, a real Dokploy API key made only of letters was not detected, and a random 64-character key containing the letters `HIGH` was skipped. Keys with digits and no stopword were caught. The [extra Gitleaks rule](#the-extra-gitleaks-rule) closes part of this gap for long values.

Do not rely on the scanners alone. Keep credentials out of source, rotate any that were committed, and add a custom Gitleaks rule to `.gitleaks.toml` if your keys have a recognisable format.

## Security scans: dependencies, code, Docker and workflows

Four more tools run in five stages, one after another (Semgrep runs twice: a report and the blocking SAST stage). Each runs even when an earlier one failed.

| Purpose | Tool |
|---|---|
| Vulnerable dependencies | OSV-Scanner |
| Code vulnerabilities (SAST) | Semgrep Community Edition |
| Dockerfile, compose and IaC misconfiguration | Trivy |
| Insecure GitHub Actions workflow files | zizmor |

Every action is pinned to a commit SHA and every scanner image to a digest. To get newer pins, run `dokstage upgrade` after a Dokstage release.

To accept a finding instead of fixing it, use the ignore file listed in [what blocks a deploy](SETUP.md#scanners-what-blocks-a-deploy).

### OSV-Scanner dependency scan

**What it does:** `osv-scanner scan source -r /src` reads every lockfile in the repository (`package-lock.json`, `pnpm-lock.yaml`, `poetry.lock` and so on) and looks each package version up in the OSV vulnerability database.

**What fails it:** any known vulnerability, of any severity.

**How to fix it:** upgrade the package. If no fix exists or it does not affect you, record it in `osv-scanner.toml` next to the lockfile. A repository with no lockfile passes: OSV-Scanner exits 128 ("nothing to scan"), which the stage accepts with `--ok-exit=128`.

### Semgrep static analysis (SAST) and the Semgrep report

Static application security testing (SAST) reads your source code for unsafe patterns, without running it. Semgrep does this in two stages, both with the registry ruleset `p/default` and with metrics off:

- **Semgrep report (WARNING/INFO, not blocking)** (`--severity=WARNING --severity=INFO`) lists the less serious findings, such as a bare `eval()`. It never fails on findings. If Semgrep itself crashes, the stage is marked failed in the email, but the workflow step has `continue-on-error: true`, so the deploy still goes ahead and the run counts as passed.
- **SAST (Semgrep)** (`--error --severity=ERROR`) fails on any ERROR severity finding. Command injection through Express request data, such as `exec('ls ' + req.query.dir)`, is ERROR level.

**How to fix it:** fix the code, or mark an accepted line with a `# nosemgrep` comment, or exclude paths in `.semgrepignore`.

The ruleset `p/default` changes over time, even though the scanner image is pinned by digest. If you need byte-for-byte repeatable results, vendor a rules file.

### Trivy Dockerfile and IaC scan

**What it does:** `trivy config --exit-code 3 --severity HIGH,CRITICAL` checks Dockerfiles, compose files, Kubernetes manifests and other infrastructure as code (IaC) for misconfiguration, such as a container running as root.

**What fails it:** any HIGH or CRITICAL finding.

**How to fix it:** fix the file, or list the check ID in `.trivyignore`.

### zizmor workflow security scan

**What it does:** `zizmor --offline .` reads **every** workflow in `.github/workflows`, including your own, and looks for unsafe GitHub Actions patterns. Examples: an action not pinned to a commit SHA, a token saved in the checkout, or a dangerous `pull_request_target` trigger.

**What fails it:** any finding.

**How to fix it:** pin each action to a commit SHA, add `permissions: contents: read`, and set `persist-credentials: false` on `actions/checkout`. To accept a finding, add a `# zizmor: ignore[<rule>]` comment on that line.

### How a scanner failure differs from a finding

A scanner stage can fail for two reasons: the tool found something, or the tool **failed to run** (Docker could not start or pull the image, the tool crashed, or it rejected a flag). The log tells them apart. A tool failure is marked "the tool failed to run (exit N); this is not a scan result". Both fail the run.

This works through exit codes, passed to `stage.mjs --scan`:

| Tool | Exit code for findings | Flags |
|---|---|---|
| Gitleaks | 3 | `--exit-code 3`, `--findings-exit=3` |
| TruffleHog | 183 (`--fail`) | `--findings-exit=183` |
| OSV-Scanner | 1; 128 means nothing to scan | `--ok-exit=128` |
| Semgrep | 1 | (default) |
| Trivy | 3 | `--exit-code 3`, `--findings-exit=3` |
| zizmor | 11 to 14, by the highest severity found | `--findings-exit=11,12,13,14` |

Gitleaks and Trivy exit 1 both for findings and for fatal errors, so each is told to use exit code 3 for findings. Without `--findings-exit`, the findings code is 1. `--findings-exit` takes a comma-separated list.

## Lint, typecheck and build

**What it does:** `.dokstage/lint-build.sh` runs the checks your project already defines. It detects the stack from the files in the folder.

- **Node.js** (`package.json` present):
  1. Install dependencies with the project's package manager: `pnpm-lock.yaml` through corepack pnpm (`--frozen-lockfile`), `yarn.lock` through corepack yarn, `package-lock.json` with `npm ci`, otherwise `npm install`. For yarn, a Yarn 2+ (Berry) lockfile (it has a `__metadata:` line) installs with `--immutable`, and a Yarn 1 lockfile with `--frozen-lockfile`. Corepack's `pnpm` and `yarn` shims are put on `PATH` first, so your own scripts can call them. They are also added to `$GITHUB_PATH`, so your steps after this stage can call them too.
  2. Lint: `npm run lint` if the script exists, otherwise `oxlint` at the pinned version.
  3. Typecheck: if `tsconfig.json` exists, the project's own `node_modules/.bin/tsc --noEmit`. If TypeScript is not installed, the typecheck is skipped with a warning. It never runs `npx tsc`, because that could install an unrelated package named `tsc`.
  4. Build: `npm run build` if the script exists.
  5. Yarn Plug'n'Play (a `.pnp.cjs` file in the folder, or at the repository root for a workspace member, so there is no `node_modules`): lint and build run with `corepack yarn run` instead of `npm run`, and the typecheck runs `corepack yarn run tsc --noEmit` when that folder's `package.json` lists `typescript`.
- **Python** (`pyproject.toml` or `requirements.txt`): a virtual environment under `$RUNNER_TEMP`, ruff at the pinned version, then `ruff check .`.
- **With several apps** (`DOKPLOY_APPS`): the same checks also run inside each app's folder. A folder listed in the root's workspaces is not installed a second time (`workspaces` in `package.json` for npm and yarn, `packages` in `pnpm-workspace.yaml` for pnpm). When the root has no lint script, its `oxlint` run already covers every folder, so an app folder without a lint script is not linted again. A folder with no `package.json` or Python project file gets a warning.
- **Other stacks** skip this stage. Add real checks as [custom CI steps](STEPS.md).

**What fails it:** any failed install, lint, typecheck or build. A failure does not stop the rest: a failed lint still lets the build run, and a failed app still lets the next app run. The stage lists every failure at the end. A failed install skips the other checks in that folder. An app folder that does not exist is recorded as a failure (`<dir>: folder not found`).

**How to fix it:** run the same command on your computer, for example `npm run lint`, and fix what it reports. If ruff reports thousands of errors, the project has no ruff configuration yet; see [troubleshooting](TROUBLESHOOTING.md#why-does-a-check-fail). mypy is not run by default; add it as a `test` step.

## Pre-deploy steps: database migrations before deploy

**What it does:** your steps placed `after: checks` (phase `pre-deploy`) run here, after every check passed and before the deploy. This is the place for database migrations. See [custom CI steps](STEPS.md) for how to add one.

**What fails it:** a step that exits with an error, or that lists a secret that does not exist. The steps behind it do not run, and **nothing is deployed**.

**How to fix it:** read the step's log in the email or the run. A migration runs **on the CI runner**, so the runner must be able to reach the staging database.

## Deploy to Dokploy and wait for the result

**What it does:** `wait-deploy.mjs` asks Dokploy to deploy your application and waits until that deployment finishes. In order:

1. Validate `DEPLOY_TIMEOUT_MINUTES` (default 15, must be a positive number). The config check already caught an invalid value; this is a second guard, and it also fails **before** anything is deployed.
2. `GET /api/deployment.all?applicationId=...` and remember every existing deployment ID.
3. `POST /api/application.deploy` with the application ID, a title containing the short commit SHA, and the repository name.
4. Poll `deployment.all` every 5 seconds. Only deployments **not** in the remembered set count. If Dokploy echoes our title (`dokstage <sha> run <run id>`) on a new deployment, only that one counts, so a manual deployment finishing meanwhile is not mistaken for ours. If Dokploy stores a different title (it did in a real run), any new deployment counts, and a timeout then lists the deployments it saw. Up to 4 failed polls in a row are tolerated; the 5th aborts. The first deployment to reach `done`, `error` or `cancelled` ends the wait: `done` passes, anything else fails.
5. The timeout is **wall-clock** time, so slow polls cannot stretch it. If no new deployment finishes in time, the stage fails with a message naming the application (and the last poll error, if any).

**Safety:** every Dokploy request has a 15-second timeout. Redirects are not followed, so the API key is never re-sent to another address; if `DOKPLOY_URL` redirects, the error says so and names only the scheme (`https://`), not the address, because `DOKPLOY_URL` is a secret. Authentication is the `x-api-key` header. Error messages never contain the API key, and long responses from Dokploy are cut to 500 characters. The poll follows Dokploy's public API reference; it has not been tested against every Dokploy version.

**With several apps** (`DOKPLOY_APPS`), these steps run for one app after another, in list order. The first failure stops the stage, and later apps are not deployed. The timeout applies to each app, within the job's 60-minute limit.

**What fails it:** the deployment ends `error` or `cancelled`, the wait times out, or Dokploy cannot be reached (wrong URL, wrong key, unknown application ID).

**How to fix it:** open the deployment's log in Dokploy for a build error. For a timeout, raise `DEPLOY_TIMEOUT_MINUTES` (for example `gh variable set DEPLOY_TIMEOUT_MINUTES --body 25`), keeping it well below 60. For an unknown application, run `dokstage dokploy id <project> <app>` to get the right ID.

## Health check after deploy

**What it does:** `health-check.mjs` requests `HEALTH_URL` up to 30 times, 2 seconds apart, and gives each request 10 seconds. Any 2xx response passes.

- An endpoint that answers quickly with an error is retried for about a minute.
- One that hangs on every attempt can take up to about six minutes before the stage fails.
- An unset `HEALTH_URL`, or one that is not a full `http://` or `https://` URL, fails at once and names the variable.
- With several apps, each app's health URL is checked, all of them even after one fails. An app without a health URL is skipped.

**What fails it:** no 2xx answer in time. The log shows the last result, such as `HTTP 502` or a connection error.

**How to fix it:** use a URL that answers 2xx once the app is up, such as `/health`. If the app needs longer to start, check its start-up logs in Dokploy. The deploy is not undone when the health check fails.

## Post-deploy steps

**What it does:** your steps placed `after: deploy` run between the deploy and the health check. Steps placed `after: health-check` run after the health check. Both are phase `post-deploy`, for seeding data or a smoke test against the live staging app.

**What fails it:** a step that exits with an error, or that lists a secret that does not exist. It marks the run failed and stops everything behind it; a step placed `after: deploy` that fails also skips the health check. The deploy is **not** undone.

## Email notifications

**What it does:** `notify.mjs` runs last and always (`if: always()`), even after a failure or a cancel. It sends one email in one of three states: passed, failed, or cancelled or timed out. The email shows:

- the repository, branch, commit, author and a button to the run;
- every stage and step, marked passed, failed, cancelled or not run;
- with several apps, one line per app: `deployed`, `failed`, `skipped` or `unfinished`, and `healthy` or `unhealthy`;
- for a failure, the last lines of each failed stage (60 lines for one failure, 40 each for several), with the full output attached as `stage.log`. A stage stopped by a cancel or timeout is included the same way, so you can see what it was doing.

The email is HTML with a plain-text copy. It adapts to dark mode and phone screens and loads nothing from the internet.

**What it never emails.** Lines where a scanner or linter quotes your source code are replaced with `[source lines not emailed]`, because that code could contain a secret. When a secrets scan fails, only that scan's output is emailed; the rest stays in the GitHub run.

**How it is sent:** with the service in the `MAIL_PROVIDER` variable: `resend` (the Resend API), `gmail` or `smtp`. SMTP is a hand-written client with no dependency: TLS from the start on port 465, STARTTLS on any other port, and login with AUTH PLAIN or LOGIN. Setup for each provider: [email reports](EMAIL.md).

- `MAIL_PROVIDER` set to `none`, or unset with no `RESEND_API_KEY`: no email, with a log line. An old setup with only `RESEND_API_KEY` is treated as `resend`.
- A chosen provider with a missing or invalid setting (host, password, sender, no valid recipient, bad port): no email, with a `::warning::` that names the setting. An invalid address among several recipients is skipped with a warning that gives only how many were skipped (`Ignoring 1 invalid entry in MAIL_TO`), never their text, because `MAIL_TO` is a secret. The rest still get the report.
- A server that does not offer STARTTLS on a port other than 465 is refused before any login is sent. The whole SMTP exchange is limited to 30 seconds.
- Recipients can be written as `a@x.com, b@x.com`, a JSON array, or separated by semicolons or spaces.

**What fails it:** nothing. A send error is logged as a `::warning::` and never changes the run result.

## Stage log and secret redaction

Every stage and every step runs through `stage.mjs`. It streams the output to the GitHub log and appends one record (name, result, output) per stage to `$RUNNER_TEMP/dokstage/stages.jsonl`. The email is built from these records.

**Cancelled runs.** Each stage writes its name to `running-stage.txt` while it runs. If the job is cancelled or times out during a stage, that stage is recorded as cancelled, and the email names it as the one that was running.

**Size.** Each record keeps the last 5 MB of output. Which parts of a failed stage's output are emailed and attached is described under [email notifications](#email-notifications).

**Redaction** (replacing secret values with `***`). GitHub hides secrets in its own log view, but not in text the pipeline emails itself. So `stage.mjs` removes known secret values from the output it keeps:

- for your steps, the values of all repository secrets passed to the step runner;
- for every stage, `DOKPLOY_URL`, `DOKPLOY_APPLICATION_ID` and any environment variable of that stage whose name contains `API_KEY`, `TOKEN`, `SECRET`, `PASSWORD` or `PASSWD`.

Short values are left alone: under 6 characters for step secrets, under 8 for environment variables. Redaction applies to the stored and emailed log, and runs before the log is cut to 5 MB, so a cut cannot leave half a secret behind. It does not change what GitHub shows in the console.

## Updating pinned versions

**For Dokstage maintainers only.** Your own repository needs none of this: its workflow already holds the resolved SHAs and digests, and `dokstage upgrade` brings in the pins of a newer Dokstage release.

Every GitHub Action is pinned to a commit SHA and every scanner image to a digest, so an upstream change cannot slip into the pipeline. In the Dokstage source, all pins are in `templates/versions.json`; the workflow template only holds placeholders. Whenever you bump one:

```bash
# Action commit SHA (use the peeled ^{} line for annotated tags)
git ls-remote --tags https://github.com/actions/checkout 'refs/tags/v7.0.1' 'refs/tags/v7.0.1^{}'

# Image digest: HEAD the manifest and read docker-content-digest (needs a registry token)
curl -sI -H "Authorization: Bearer $TOKEN" \
  -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
  https://ghcr.io/v2/<owner>/<image>/manifests/<tag>
```

Then run `npm test` (the workflow tests check that every placeholder resolves to a 40-character hex SHA or a `sha256` digest), update the `_notes` line, and ship a release. Teammates pick up the new pins with `dokstage upgrade`.

## Verified against a live pipeline

The pipeline was run end to end on a real repository, on self-hosted and GitHub-hosted runners. The run covered the gate, the config check, every scanner, the lint and build stage, all three step phases, secret filtering for steps, the Dokploy deploy-and-wait, the health check, email, a PR merge and a direct push to the staging branch.

Deliberate mistakes confirmed that each of these stops or fails the run at the right stage: a new secret, a bad `pull_request_target` workflow, a lint error, a failing test or migration step, a failing post-deploy step, an unreachable health URL, an invalid `DEPLOY_TIMEOUT_MINUTES`, a missing `HEALTH_URL` and an unset `STAGING_BRANCH`. OSV-Scanner, Semgrep and Trivy each reported findings.

That run predates running all checks together and choosing step positions, which are covered by the test suite only.

## Known gaps

- Semgrep rules (`p/default`) come from the registry and change over time; the scanner image is pinned, the rules are not.
- A deploy started by someone else at the same moment is only told apart when Dokploy echoes our deployment title back.
- TruffleHog runs `--only-verified`, so it only fails on a secret it can confirm is live; this could not be exercised with a fake credential.
- GitHub masks secret values in logs, but the names of all repository secrets appear in the step-runner's `DOKSTAGE_SECRETS` environment block in the job log.
- OSV-Scanner fails on any finding, not only high or critical.
- `mypy` is not run by default.
- With several apps, there is no rollback and no deploy-only-what-changed; see [the limits](SETUP.md#limits).
- The step jobs receive all repository secrets in one environment variable (`DOKSTAGE_SECRETS`). Linux limits one variable to 128 KiB, so an organization whose visible secrets add up to more than that will see the step stages fail to start, even with no step files.
- Log redaction replaces exact secret values. A multi-line secret (such as a private key) that a tool prints re-formatted may not match. (The 5 MB cut is not a gap: redaction runs before it.)
- `DEPLOY_TIMEOUT_MINUTES` accepts any positive number, but the whole job is limited to 60 minutes, so keep it well below that (the scans and build run first). With several apps each deploy has its own timeout, one after another; the config check warns (it does not fail) when apps times minutes reaches 45 (for one app, when the timeout alone does).
- Quick pushes: GitHub keeps only one pending run per concurrency group (`dokstage-<ref>`, `cancel-in-progress: false`), so a queued run replaced by a newer push is cancelled before it starts and sends no email. The newest run covers those commits and reports.
- `dokstage doctor` cannot read a secret's value, so it cannot confirm that the stored `DOKPLOY_APPLICATION_ID` still exists unless you export it in your shell.
