# Dokstage pipeline reference: stages, scanners and deploy-and-wait

This page describes what the pipeline does on every push to your staging branch: the two jobs, each stage and when it fails, the six scanners, how Dokstage deploys to Dokploy and waits for the result, the health check, the email report, and how to update pinned versions. For first-time setup, use the [README](../README.md).

The generated workflow is `.github/workflows/dokstage-staging.yml`. It triggers on every push and on manual dispatch, and has two jobs.

## Jobs

**`gate`** runs on `ubuntu-latest`. It fails with a clear message if the variable `STAGING_BRANCH` is unset, and outputs whether the pushed branch equals it.

**`staging`** runs only when the gate says so. It runs on `${{ vars.STAGING_RUNNER || 'ubuntu-latest' }}`, with a 60-minute timeout. A deploy that is already running is never cancelled (`cancel-in-progress: false`). If several pushes arrive while it runs, GitHub keeps only the newest one waiting; that run scans and deploys everything up to that commit, so the earlier commits are still covered.

## Stages

Every stage except checkout, Node setup and the final Notify step runs through `node .dokstage/stage.mjs "<name>" -- <command>`, which streams output, saves it to `$RUNNER_TEMP/dokstage/last-stage.log`, and writes the stage name to `failed-step.txt` on failure.

| # | Stage | What runs | Fails the run when |
|---|---|---|---|
| 1 | Config check | Verifies `STAGING_BRANCH`, `HEALTH_URL`, `DOKPLOY_URL`, `DOKPLOY_API_KEY`, `DOKPLOY_APPLICATION_ID` are set; with [several apps](SETUP.md#several-applications-in-one-repo), checks `DOKPLOY_APPS` instead of `HEALTH_URL` and the ID | any is empty or the list is broken (each is named) |
| 2 | Secrets scan (Gitleaks) | `gitleaks git --redact --no-banner /repo`, full history | always blocks on findings |
| 3 | Secrets scan (TruffleHog) | `trufflehog filesystem /pwd --only-verified --no-update --fail`, honouring `.trufflehogignore` | always blocks on verified secrets |
| 4 | Dependency scan | OSV-Scanner `scan source -r /src` | `SCAN_MODE=block` and any finding |
| 5a | Semgrep report | Semgrep `scan --config p/default --severity=WARNING --severity=INFO`, report only | never fails on findings (a tool crash fails the stage in either mode) |
| 5 | SAST | Semgrep `scan --config p/default --metrics=off --error --severity=ERROR` | `SCAN_MODE=block` and any ERROR severity finding (see note below) |
| 6 | Docker/IaC scan | Trivy `config --exit-code 3 --severity HIGH,CRITICAL` (run with `--findings-exit=3`) | `SCAN_MODE=block` and any finding |
| 7 | Workflow security | zizmor `--offline .` over your workflows | always blocks on findings |
| 8 | Lint, typecheck and build | `.dokstage/lint-build.sh` | any command fails |
| 9 | Steps: test | your `phase: test` step files | a required step fails |
| 10 | Steps: pre-deploy | your `phase: pre-deploy` step files (migrations) | a required step fails |
| 11 | Dokploy deploy | `wait-deploy.mjs`: deploy and wait, one app after another when there are several | deployment ends `error` or `cancelled`, or times out |
| 12 | Health check | `health-check.mjs` against `HEALTH_URL`, or each app's health URL | not healthy in time |
| 13 | Steps: post-deploy | your `phase: post-deploy` step files | a required step fails (the deploy is not undone) |
| 14 | Notify | `notify.mjs`, runs always | never (a send error is a warning) |

`SCAN_MODE` is validated: `warn`, `block` or empty (= `warn`), case-insensitive. Any other value (for example `strict`) fails the config check with `SCAN_MODE must be warn or block`, and a soft stage also fails on it, so a typo can never silently turn blocking off. `init` validates it too.

Stages 4 to 6 are **soft** (`stage.mjs --soft`). For these, **exit code 1 means findings**: in `SCAN_MODE=warn` (the default) it is reported as a warning and the run continues, in `block` it fails. **Any other non-zero exit means the tool failed to run** (Docker could not start or pull the image, 125-127, a crash, a rejected flag, a signal) and fails the stage in both modes, because that is not a scan result. The findings code can be overridden with `--findings-exit`: Trivy exits 1 both for findings and for fatal errors (a failed database download, say), so it is run with `--exit-code 3` and `--findings-exit=3`, which turns a Trivy crash into a tool failure. An exit code can be declared as "nothing to scan" with `--ok-exit`: the dependency scan uses `--ok-exit=128`, which OSV-Scanner returns when a repo has no lockfiles. Stages 2, 3 and 7 are never soft.

### Scanners

| Purpose | Tool | Pinned in `templates/versions.json` as |
|---|---|---|
| Secrets in history | Gitleaks | `images.gitleaks` |
| Verified live secrets | TruffleHog | `images.trufflehog` |
| Vulnerable dependencies | OSV-Scanner | `images.osv-scanner` |
| Code vulnerabilities | Semgrep Community Edition | `images.semgrep` |
| Dockerfile / compose / IaC misconfiguration | Trivy | `images.trivy` |
| Insecure workflow files | zizmor | `images.zizmor` |

#### The extra Gitleaks rule

The pipeline builds the Gitleaks config at run time (`gitleaks-config.mjs`): your repository's own `.gitleaks.toml` (allowlists, custom rules) plus one Dokstage rule, `dokstage-credential-assignment`.

- **It flags** a high-entropy value of 64 or more characters assigned to a name containing `key`, `secret`, `token`, `password`, `credential` or `auth`. That includes all-letter values and values containing common words, which Gitleaks' default generic rule skips.
- **Names it matches:** `api_key`, `*_key` (private, signing, encryption, access, master, app, hmac, jwt), `secret`, `token`, `password`, `credential` and `auth`, also `Authorization: Bearer ...`, `:=` and `['x-api-key'] = ...`.
- **What it ignores:** lines naming a certificate, hash, path, URL, public key or checksum are allowlisted, and the entropy floor (4.3) keeps ordinary long text out.
- **What still slips through:** hex keys and shorter all-letter keys.

#### Neither secret scanner is complete

Gitleaks scans every commit for credential patterns, including ones TruffleHog cannot verify live. TruffleHog reports only secrets it can confirm are valid. They complement each other, but **neither catches everything**. Gitleaks' generic rule deliberately ignores all-letter strings (no digits) and matches containing common words ("stopwords", such as `high` or `test`). In a live test a real Dokploy API key made only of letters was not detected, and a random 64-character key containing the letters `HIGH` was skipped, while keys with digits and no stopword were caught.

Do not rely on the scanners alone: keep credentials out of source, rotate any that were committed, and add a custom Gitleaks rule if you have a recognisable key format.

**Allowlisting old findings.** Gitleaks scans full history, so credentials leaked in old commits fail every run until you rotate them and rewrite history. As a stop-gap, add a `.gitleaks.toml` that allowlists those specific commits (new commits are still scanned). Delete it once history is clean:

```toml
[extend]
useDefault = true

[allowlist]
description = "Historical findings; rotate the credentials, purge history, then delete this file"
commits = ["<full commit sha>", "<full commit sha>"]
```

The pipeline prints each finding (rule, file, commit) with the secret redacted, so a failure tells you what to fix.

**Semgrep gates on ERROR severity.** The SAST stage fails (in `block` mode) only on ERROR findings. WARNING and INFO findings, such as a bare `eval()`, are listed by the separate **Semgrep report** stage, which never blocks. Command injection through Express request data (`exec('ls ' + req.query.dir)`) is ERROR level. Semgrep uses the registry ruleset `p/default`, which changes over time even though the scanner image is pinned by digest; vendor a rules file if you need byte-for-byte reproducibility.

### Lint, typecheck and build (`lint-build.sh`)

- **Node** (`package.json` present): install with the project's package manager (`pnpm-lock.yaml` or `yarn.lock` through corepack, `package-lock.json` with `npm ci`, otherwise `npm install`); then `npm run lint` if defined, else `oxlint` at the pinned version; the project's own `node_modules/.bin/tsc --noEmit` if `tsconfig.json` exists; `npm run build` if defined. If `tsconfig.json` exists but TypeScript is not installed, the typecheck is skipped with a warning. It never runs `npx tsc`, because that could install an unrelated package.
- **Python** (`pyproject.toml` or `requirements.txt`): a venv under `$RUNNER_TEMP`, ruff at the pinned version, `ruff check .`.
- With several apps (`DOKPLOY_APPS`), the same checks also run inside each app's folder. A folder listed in the root's workspaces is not installed a second time: `workspaces` in `package.json` for npm and yarn, `packages` in `pnpm-workspace.yaml` for pnpm. A folder with no `package.json` or Python project file gets a warning.
- Other stacks skip this stage. Add real checks as [steps](STEPS.md).

## Triggers and gating

The workflow runs on every push, but the `gate` job compares the full ref with `refs/heads/<STAGING_BRANCH>`: pushing a **tag** with the same name as the branch does not deploy. The `staging` job's first stage is **Config check**, run through the stage runner like every other stage, so a missing secret is named in the failure email (`Config check`), not "unknown step". All scanner containers mount the workspace **read-only**, so a root-owned scanner cannot leave files that break the next checkout on a persistent self-hosted runner. TruffleHog's `Raw result:` lines (the live secret it found) are removed from the console and the emailed log with `--hide`.

## Deploy and wait

`wait-deploy.mjs` does the following, in order:

1. Validate `DEPLOY_TIMEOUT_MINUTES` (default 15, must be a positive number). Invalid values fail **before** anything is deployed.
2. `GET /api/deployment.all?applicationId=...` and remember every existing deployment id.
3. `POST /api/application.deploy` with the application ID, a title containing the short commit SHA, and the repository name.
4. Poll `deployment.all` every 5 seconds. Only deployments **not** in the remembered set count, and if Dokploy echoes our title (`dokstage <sha> run <run id>`) on a new deployment, only that one counts, so a manual deployment finishing meanwhile is not mistaken for ours. If Dokploy stores a different title (it did in a real run), any new deployment counts; a timeout then lists the deployments it saw. Up to 4 failed polls in a row are tolerated; the 5th aborts. The first one to reach `done`, `error` or `cancelled` ends the wait: `done` passes, anything else fails.
5. The timeout is **wall-clock** time, so slow polls cannot stretch it. If no new deployment finishes in time, fail with a message naming the application (and the last poll error, if any). Error messages never contain the API key and upstream bodies are truncated.

Every Dokploy request has a 15-second timeout, and redirects are not followed (the API key is never re-sent to another address): if `DOKPLOY_URL` redirects, the error tells you the address to use instead. Authentication is the `x-api-key` header. Dokploy's behaviour here follows its public API reference; the poll has not been tested against every Dokploy version.

With several apps (`DOKPLOY_APPS`), these steps run for one app after another, in list order. The first failure stops the stage, and later apps are not deployed. The timeout applies to each app, within the job's 60-minute limit.

## The stage log and secrets

Each stage also records that it is running (`running-stage.txt`) and clears the previous stage's log when it starts. If a job is cancelled or times out mid-stage, the email names that stage ("... while this stage was running", the job was cancelled or timed out) instead of blaming an earlier one.

Every stage's output is captured to `$RUNNER_TEMP/dokstage/last-stage.log` (capped at the last 5 MB) and the log tail and attachment are emailed. GitHub masks secrets in its own UI but not in text the pipeline emails itself, so `stage.mjs` redacts known secret values from that log: the repository secrets passed to the step runner, plus `DOKPLOY_URL` and any environment variable whose name contains `API_KEY`, `TOKEN`, `SECRET` or `PASSWORD`. Short values are left alone (under 6 characters for step secrets, under 8 for environment variables), and the redaction happens before the log is written.

## Health check

`health-check.mjs` requests `HEALTH_URL` up to 30 times, 2 seconds apart, each request limited to 10 seconds. Any 2xx response passes. An endpoint that answers quickly with an error is retried for about a minute; one that hangs on every attempt can take up to about six minutes before the stage fails. An unset `HEALTH_URL` fails immediately and names the variable. With several apps, each one's health URL is checked (all of them, even after a failure) and an app without one is skipped.

## Notification

`notify.mjs` runs on `if: always()`. It builds an email in three states (passed, failed, cancelled or timed out) with the repository, branch, commit, author and a button to the run; for a failure it adds the failed stage and the last 60 log lines (colour codes removed), with the full log attached. It is HTML with a plain-text copy, adapts to dark mode and phone screens, and loads nothing from the internet. It is sent with the service in the `MAIL_PROVIDER` variable: `resend` (the Resend API), `gmail` or `smtp` (a hand-written SMTP client, no dependency: TLS from the start on port 465, STARTTLS on any other port, login with AUTH PLAIN or LOGIN).

- `MAIL_PROVIDER` unset and no `RESEND_API_KEY`, or `none`: skipped with a log line. An old setup with only `RESEND_API_KEY` is treated as `resend`.
- A chosen provider with a missing or invalid setting (host, password, sender, no valid recipient, bad port): skipped with a `::warning::` that names it. An invalid address among several recipients is skipped with a warning and the rest still get the report.
- A server that does not offer STARTTLS on a non-465 port is refused before any login is sent. The whole SMTP exchange is limited to 30 seconds.
- Recipients can be written as `a@x.com, b@x.com`, a JSON array, or separated by semicolons or spaces.
- A send error is logged as `::warning::` and never changes the run result.

## Updating pinned versions

All pins are in `templates/versions.json`; the workflow only holds placeholders. Whenever you bump one:

```bash
# Action commit SHA (use the peeled ^{} line for annotated tags)
git ls-remote --tags https://github.com/actions/checkout 'refs/tags/v7.0.1' 'refs/tags/v7.0.1^{}'

# Image digest: HEAD the manifest and read docker-content-digest (needs a registry token)
curl -sI -H "Authorization: Bearer $TOKEN" \
  -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
  https://ghcr.io/v2/<owner>/<image>/manifests/<tag>
```

Then run `npm test` (the workflow tests check every placeholder resolves to a 40-hex SHA or a `sha256` digest), update the `_notes` line, and ship a release. Teammates pick the new pins up with `dokstage upgrade`.

## Verified against a live pipeline

Run end to end on a real repository (self-hosted and GitHub-hosted runners): the gate, config check, every scanner, the lint/build stage, all three step phases, secret filtering for steps, the Dokploy deploy-and-wait, the health check, email, a PR merge and a direct push to the staging branch. Deliberate mistakes confirmed that a new secret, a bad `pull_request_target` workflow, a lint error, a failing test or migration step, a failing post-deploy step, an unreachable health URL, an invalid `DEPLOY_TIMEOUT_MINUTES`, a missing `HEALTH_URL` and an unset `STAGING_BRANCH` each stop or fail the run at the right stage, and that OSV-Scanner, Semgrep and Trivy report findings (and fail in `block` mode).

## Known gaps

- Semgrep rules (`p/default`) come from the registry and change over time; the scanner image is pinned, the rules are not.
- A deploy started by someone else at the same moment is only told apart when Dokploy echoes our deployment title back.
- TruffleHog runs `--only-verified`, so it only fails on a secret it can confirm is live; this could not be exercised with a fake credential.
- `SCAN_MODE=block` was exercised end to end in CI for OSV-Scanner, and with the real Semgrep and Trivy binaries locally.
- GitHub masks secret values in logs, but the names of all repository secrets appear in the step-runner's `DOKSTAGE_SECRETS` environment block in the job log.
- OSV-Scanner `block` mode fails on any finding, not only high or critical.
- `mypy` is not run by default.
- With several apps, there is no rollback and no deploy-only-what-changed; see [the limits](SETUP.md#limits).
- The step jobs receive all repository secrets in one environment variable (`DOKSTAGE_SECRETS`). Linux limits one variable to 128 KiB, so an organization whose visible secrets add up to more than that will see the step stages fail to start, even with no step files.
- Log scrubbing replaces exact secret values. A multi-line secret (such as a private key) that a tool prints re-formatted, or that is cut by the 5 MB log limit, may not match.
- `DEPLOY_TIMEOUT_MINUTES` accepts any positive number, but the whole job is limited to 60 minutes, so keep it well below that (the scans and build run first).
- `dokstage doctor` cannot read a secret's value, so it cannot confirm that the stored `DOKPLOY_APPLICATION_ID` still exists unless you export it in your shell.
