# Dokstage architecture and security model

This page explains how Dokstage is built and why: the CLI and the runtime, what happens on a staging push, the main design decisions, the security model and how failures behave.

Dokstage has two halves that never run at the same time:

- The **CLI** runs on a developer's machine. It detects the stack, writes files into a target repository, sets GitHub secrets and variables through `gh`, and answers Dokploy lookups.
- The **runtime** runs inside GitHub Actions on every staging push. It is a generated workflow plus a handful of small Node scripts that the CLI copied into the target repo's `.dokstage/` folder.

The CLI is the installer; the runtime is the product. Once `init` has run, Dokstage itself is not needed to run the pipeline.

## Components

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

### One shared Dokploy client

`templates/runtime/dokploy.mjs` is the only Dokploy client. The CLI imports it for `dokploy apps|find|id` and for `init` (resolving the application ID). `init` also vendors the same file into the target repo, where `wait-deploy.mjs` uses it to deploy and poll. There is no second copy to drift.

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
    loop until a NEW deployment is done/error
      S->>D: deployment.all
    end
  end
  S->>S: post-deploy steps, health check, post-deploy steps
  S->>S: notify (always)
```

Each stage (except the final Notify step) is run through `stage.mjs`, which streams output and appends a record (name, result, output) to `$RUNNER_TEMP/dokstage/stages.jsonl`. Your steps run through it too, one record each. `notify.mjs` builds the email from those records and the planned order in `steps.mjs`.

## Key design decisions

| Decision | Why | Cost |
|---|---|---|
| Write files into the repo (mode "A") rather than a central reusable workflow | Works for GitHub organizations and personal accounts alike; no cross-repo access settings | Updates need `dokstage upgrade` in each repo. A reusable-workflow mode can be added later without redoing the runtime |
| Vendor the runtime scripts into `.dokstage/` | The runner needs no access to a private package or repo at run time | Scripts are copied into every repo and refreshed by `upgrade` |
| Zero runtime dependencies, Node 18+ | Nothing to audit or break; works with built-in `fetch` and `node:test` | Small hand-written helpers (argument parsing, a restricted YAML parser) |
| Everything from secrets and variables, nothing in the workflow | Safe to commit, same workflow for every repo | `init` or manual setup is required before the first run |
| Several apps are a list in one variable (`DOKPLOY_APPS`), deployed by one job | No app names or URLs in the repo, one scan and one email, and a fixed order (backend first) | Every push redeploys all; no parallel deploys; the application IDs are not masked in logs |
| `gate` job plus `staging` job | GitHub forbids variables in `on:`; one `if:` would skip silently when `STAGING_BRANCH` is unset | One tiny hosted-runner job per push on every branch |
| Deploy waits for a **new** deployment id | `deployment.all` also returns old finished deployments; an old `done` must never count | One extra API call before the deploy |
| Step files read at run time, one workflow slot per position | Adding or moving a step needs no workflow edit | Shell commands only, restricted YAML subset, all secrets present in that process |
| Checks run with `if: !cancelled()`; migrations and deploy keep the default | One push reports every problem, and nothing changes unless all passed | A failing run takes as long as a passing one; no warn-only mode |
| Scanners run as pinned Docker images | Same results on any runner, no install step, supply-chain pinning | Needs Docker on the runner |
| A failed email is a warning | A notification outage must not turn a good deploy red | A broken email setup can go unnoticed; the warning is in the log |

## Security model

**What is trusted:** the repository's own code at the staging branch, the maintainers who can change repository secrets, and the pinned scanner images.

**Who can reach the secrets:** the workflow file runs from the pushed branch. Anyone who can push a branch (write access) can push an edited copy of the workflow to it, and that edited copy runs with the repository's secrets, because GitHub runs the workflow file from the pushed branch. The gate protects against mistakes, not against someone with write access. Treat write access as access to repository-level secrets. For a stricter setup, protect the staging branch and use environment-scoped secrets with required reviewers.

**What is deliberately avoided**

- `pull_request_target` is never used, so code from a pull request never runs with repository secrets.
- Third-party actions are pinned to a full commit SHA; scanner images are pinned by `sha256` digest. Tags can be rewritten; digests and SHAs cannot. (Trivy's official action was compromised through rewritten tags in March 2026, and release 0.69.4 was malicious, which is why Dokstage never uses tags and never pins 0.69.4.)
- `${{ ... }}` expressions never appear inside `run:` bodies, only in `env:`, so a branch name or commit message cannot inject shell commands.
- Secret values go to `gh` on **stdin**, never on a command line, and are never written to files in the target repo. The CLI prompts mute input for secrets and never print an environment-supplied default.
- The log that the notifier emails is redacted: values of the secrets handed to step files, of `DOKPLOY_URL`, and of any environment variable named like a key, token, secret or password are scrubbed from it, because GitHub's masking does not apply to text the pipeline sends itself.
- Scanner containers mount the workspace **read-only** and never as a writer, so they cannot leave root-owned files on a persistent runner, and a scanner that fails to run (a tool failed, not a finding) fails the stage and says so.
- Per-run state lives in `$RUNNER_TEMP`, not `/tmp`, so concurrent runs on a shared runner do not overwrite each other.
- Every network call has a timeout (15 s for Dokploy, 10 s per health probe), and the deploy wait has its own configurable limit.

**Known limits**

- The step-runner process receives all repository secrets (as one JSON value) and exports only the names a step declares. They are masked in logs, but they exist in that process. Treat step files as trusted code.
- Self-hosted runners keep state between runs and put the runner user in the `docker` group, which is effectively root. Use them for private repositories only.
- Semgrep's registry rules are not pinned, and a manual deployment finishing at the same moment can only be told apart when Dokploy reports titles (see [PIPELINE.md](PIPELINE.md#known-gaps)).

## Failure behaviour

A failed check does not stop the other checks; it does stop migrations, the deploy and everything after them. The notify step always runs and lists every result. With several apps, a failed deploy also leaves the later apps undeployed (the email lists each one), and a broken `DOKPLOY_APPS` or step file fails the first stage before anything runs. These never fail silently: a missing secret or variable, an unset `STAGING_BRANCH`, a malformed or empty step file, a missing declared step secret, an invalid `DEPLOY_TIMEOUT_MINUTES`, a deploy that never produces a new deployment, a hung request. A failed email send does not fail the run.
