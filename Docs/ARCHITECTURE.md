# Dokstage architecture and security model

This page explains how Dokstage is built and why. It starts with the big picture, then the components, then what happens on a staging push. It ends with the design decisions, the security model and what happens when a stage fails.

## How Dokstage works: the CLI and the runtime

Dokstage has two halves that never run at the same time:

- The **CLI** (command-line tool) runs on a developer's machine. It writes files into a target repository, saves GitHub secrets and variables through the GitHub CLI (`gh`), and looks up Dokploy applications. It can also install the Dokstage agent skill for coding agents (`dokstage skill`).
- The **runtime** runs inside GitHub Actions on every push to the staging branch. It is a generated workflow plus a handful of small Node scripts. The CLI copies these scripts into the target repository's `.dokstage/` folder. The runtime also detects the stack (npm, pnpm or yarn; Python) at run time, in `lint-build.sh`.

The CLI is the installer; the runtime is the product. Once `init` has run, the pipeline does not need Dokstage itself.

## Components and how they connect

```mermaid
flowchart LR
  subgraph dev[Developer machine]
    CLI[dokstage CLI<br/>bin + src]
    GH[gh CLI]
  end
  subgraph pkg[This package]
    TPL[templates/<br/>workflow, runtime, steps, versions.json]
  end
  subgraph repo[Target repo]
    WF[.github/workflows/<br/>dokstage-staging.yml]
    RT[.dokstage/*.mjs<br/>runtime scripts]
    ST[.dokstage/steps/*.yml<br/>user step files]
  end
  CLI -- render + copy --> WF
  CLI -- copy --> RT
  TPL --> CLI
  CLI -- secrets + variables --> GH
  GH --> GHA[(GitHub secrets<br/>and variables)]
  WF -- runs --> RT
  RT -- reads --> ST
  RT -- API --> DOK[Dokploy]
  RT -- email --> RES[Resend or SMTP server]
```

- **Templates** (`templates/`) hold the workflow, the runtime scripts, the step-file starting points and `versions.json`, the list of pinned action and image versions.
- **The workflow** (`.github/workflows/dokstage-staging.yml`) is rendered from the template with every pin filled in.
- **The runtime scripts** (`.dokstage/*.mjs` and `lint-build.sh`) do the real work in CI: check the settings, run each stage, deploy, probe the health URL and send the email.
- **Step files** (`.dokstage/steps/*.yml`) are the user's own commands: tests, migrations, seeding. Dokstage never overwrites them.

### One shared Dokploy client

`templates/runtime/dokploy.mjs` is the only Dokploy client. The CLI imports it for `dokploy apps|find|id`, for `init` (to resolve the application IDs) and for `doctor` (to check Dokploy access). `init` also copies the same file into the target repository, where `wait-deploy.mjs` uses it to deploy and poll. There is no second copy that could drift.

## What happens on a staging push

```mermaid
sequenceDiagram
  participant GH as GitHub
  participant G as gate job
  participant S as staging job
  participant D as Dokploy
  GH->>G: push (any branch)
  G->>G: fail if STAGING_BRANCH unset
  G-->>S: run only if branch == STAGING_BRANCH
  S->>S: config check
  S->>S: every check, even after a failure (scans, lint/build, test steps)
  S->>S: only if all passed: pre-deploy steps
  loop each application (one, or the DOKPLOY_APPS list in order)
    S->>D: list deployments (remember their ids)
    S->>D: application.deploy
    loop until a NEW deployment is done/error/cancelled
      S->>D: deployment.all
    end
  end
  S->>S: post-deploy steps, health check, post-deploy steps
  S->>S: notify (always)
```

1. The **gate** job is a tiny job on the same runner as the staging job (`STAGING_RUNNER`, or `ubuntu-latest`). It fails if `STAGING_BRANCH` is not set, and lets the staging job run only when the pushed branch is the staging branch.
2. The **staging** job runs the config check, then every check, then (only if all passed) the deploy and the steps around it.
3. The **Notify** step always runs and sends the email report.

Every stage except Notify runs through `stage.mjs`. It streams the output and appends a record (name, result, output) to `$RUNNER_TEMP/dokstage/stages.jsonl`. Your steps run through it too, one record each. `notify.mjs` builds the email from those records and from the planned order in `steps.mjs`.

## Key design decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| Write the files into each repository, rather than use one central reusable workflow | Works for GitHub organizations and personal accounts alike; no cross-repository access settings | Each repository needs `dokstage upgrade` to get updates. A reusable-workflow mode can be added later without redoing the runtime |
| Copy ("vendor") the runtime scripts into `.dokstage/` | The runner needs no access to a private package or repository at run time | Every repository has its own copy, refreshed by `upgrade` |
| Zero runtime dependencies, Node 18+ | Nothing to audit or break; built-in `fetch` and `node:test` are enough | Small hand-written helpers (argument parsing, a restricted YAML parser) |
| All settings come from secrets and variables; none are in the workflow | Safe to commit, and the same workflow fits every repository | `init` or manual setup is required before the first run |
| Several apps are a list in one variable (`DOKPLOY_APPS`), deployed by one job | No app names or URLs in the repository, one scan and one email, and they deploy in the order you list them (so you can put the backend first) | Every push redeploys all apps; no parallel deploys; the application IDs are not masked in logs |
| A `gate` job plus a `staging` job | GitHub does not allow variables in `on:`, and a single `if:` would skip silently when `STAGING_BRANCH` is unset | One tiny job per push, on every branch, on the `STAGING_RUNNER` runner. With a self-hosted runner nothing uses GitHub-hosted minutes, but a push to any branch waits while that runner is busy or offline |
| The deploy waits for a **new** deployment id | `deployment.all` also returns old, finished deployments; an old `done` must never count | One extra API call before the deploy |
| Step files are read at run time, with one workflow slot per position | Adding or moving a step needs no workflow edit | Shell commands only, a restricted YAML subset, and all secrets present in the step-runner process |
| Checks run with `if: !cancelled() && steps.config.outcome == 'success'` (they run even after another check fails, but not after a failed config check); migrations and the deploy keep the default condition | One push reports every problem, and nothing changes unless all checks passed | A failing run takes as long as a passing one; there is no warn-only mode |
| Scanners run as pinned Docker images | Same results on any runner, no install step, supply-chain pinning | The runner needs Docker |
| A failed email is a warning | An email outage must not turn a good deploy red | A broken email setup can go unnoticed; the warning is in the log |

## Security model: secrets, pinning and trust

**What is trusted:** the repository's own code on the staging branch, the maintainers who can change repository secrets, and the pinned scanner images.

**Who can reach the secrets:** GitHub runs the workflow file from the pushed branch. Anyone who can push a branch (write access) can push an edited copy of the workflow, and that copy runs with the repository's secrets. The gate protects against mistakes, not against someone with write access. Treat write access as access to repository-level secrets. For a stricter setup, protect the staging branch so only trusted people can push to it. Do not move the Dokstage secrets into a GitHub environment: the staging job does not use one, so it could not read them.

**What is deliberately avoided**

- `pull_request_target` is never used, so code from a pull request never runs with repository secrets.
- Every action (`actions/checkout`, `actions/setup-node`) is pinned to a full commit SHA, and every scanner image to a `sha256` digest. A SHA or digest names one exact build; a tag such as `v1` can be moved to point at different code. (Trivy's official action was compromised through rewritten tags in March 2026, and release 0.69.4 was malicious. That is why Dokstage never uses tags and never pins 0.69.4.)
- `${{ ... }}` expressions never appear inside `run:` bodies, only in `env:`, so a branch name or commit message cannot inject shell commands.
- Secret values go to `gh` on **stdin**, never on a command line, and are never written to files in the target repository. The CLI prompt hides what you type for the API key and email passwords or keys, and shows any default for them only as `[hidden default]`. Some values are saved as GitHub secrets but are not passwords (`DOKPLOY_URL`, `MAIL_FROM`, `MAIL_TO`, `SMTP_USER`); the prompt shows these and their defaults as usual.
- The log that the notifier emails is redacted, because GitHub's masking (hiding secret values in the job log) does not apply to text the pipeline sends itself. Redaction is per stage. Every stage scrubs the values of its own environment variables named like `API_KEY`, `TOKEN`, `SECRET`, `PASSWORD` or `PASSWD`, plus `DOKPLOY_URL` and `DOKPLOY_APPLICATION_ID` (8 characters or more). Only your step stages also scrub every repository secret value (6 characters or more), because only they receive them. Redaction applies to the stored and emailed log, and runs before it is cut to 5 MB, so a cut cannot leave part of a secret unredacted. The console log relies on GitHub's own masking.
- Scanner containers mount the workspace **read-only**, so they cannot leave root-owned files on a persistent runner. A scanner whose tool failed to run fails the stage and says it is not a finding; every scanner is run so that its exit code tells the two apart.
- Per-run state lives in `$RUNNER_TEMP`, not `/tmp`, so concurrent runs on a shared runner do not overwrite each other.
- Every network call has a timeout (15 s for Dokploy, 10 s per health probe), and the deploy wait has its own limit (`DEPLOY_TIMEOUT_MINUTES`, 15 minutes by default).

**Known limits**

- The step-runner process receives all repository secrets as one JSON value (`DOKSTAGE_SECRETS: ${{ toJSON(secrets) }}` in the workflow, marked as a deliberate zizmor exception) and exports to each step only the names that step declares. GitHub masks them in logs, but they exist in that process. Treat step files as trusted code.
- "Lint, typecheck and build" installs your project's dependencies, and their install scripts run as the runner user in the same job. So the workflow first copies `.dokstage/` to `$RUNNER_TEMP/dokstage-runtime` (a step with `if: always()`, so Notify finds its script even when setup failed; it still runs before any install), and every step that gets secrets runs the Dokstage scripts and your step files from that copy. A dependency that rewrites `.dokstage/` cannot change what runs with secrets. This is not a hard boundary: such code can still write to `$RUNNER_TEMP` or `$GITHUB_ENV`, and any step that runs project code (`npm test`, a migration) hands the secrets that step lists to your dependencies. Commit a lockfile, review dependency updates, and prefer ephemeral runners (GitHub-hosted, or self-hosted with `--ephemeral`).
- Self-hosted runners keep state between runs, and the runner user must be in the `docker` group, which is effectively root. Use them for private repositories only.
- Semgrep's registry rules (`p/default`) are not pinned, so results can change between runs.
- If someone starts a manual deploy in Dokploy while the pipeline waits, Dokstage can tell the two apart only when Dokploy reports deployment titles; otherwise the manual one may be taken as this run's result (see [known gaps in PIPELINE.md](PIPELINE.md#known-gaps)).

## What happens when a stage fails

A failed check does not stop the other checks, but it does stop migrations, the deploy and everything after them. The Notify step always runs and lists every result. With several apps, a failed deploy also leaves the later apps undeployed, and the email lists each one. A broken `DOKPLOY_APPS` value or step file fails the first stage, the config check, before anything else runs.

These never fail silently: a missing secret or variable, an unset `STAGING_BRANCH`, a malformed or empty step file, a missing declared step secret, an invalid `DEPLOY_TIMEOUT_MINUTES`, a deploy that never produces a new deployment, and a hung request. The staging job also has a 60-minute limit. Only a failed email send does not fail the run.
