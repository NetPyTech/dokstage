# Security policy

Dokstage installs a CI/CD pipeline that handles deployment credentials, so we take security reports seriously. This page explains how to report a vulnerability, which versions get fixes, and what counts as a Dokstage vulnerability.

## How to report a vulnerability

**Please do not open a public issue for a security problem.**

Use GitHub's private vulnerability reporting: open the repository's **Security** tab, choose **Report a vulnerability**, and describe the problem. Only you and the maintainers can see the report.

Helpful details:

- what you found and which file or command is involved
- the Dokstage version (`dokstage --version`) and your Node version
- steps to reproduce, or a short proof of concept
- the impact you expect (for example, "a secret appears in the emailed log")
- please remove real credentials from anything you send

We aim to acknowledge a report within a few days and to keep you updated until it is fixed. We will credit you in the release notes unless you prefer otherwise.

## Supported versions

Only the latest published release receives security fixes. Please upgrade (`npx dokstage@latest upgrade`) and check that the problem still happens before you report it.

## Scope: what counts as a Dokstage vulnerability

In scope:

- the CLI (`src/`, `bin/`);
- the generated workflow and the runtime scripts it installs (`templates/`);
- the agent skill (`skills/dokstage/SKILL.md`), for example if it would lead a coding agent to expose a secret;
- how all of these handle secrets, logs and the commands they run.

Out of scope: vulnerabilities in the third-party tools Dokstage runs (Gitleaks, TruffleHog, OSV-Scanner, Semgrep, Trivy, zizmor), in Dokploy, or in GitHub Actions itself; report those to their own projects. Findings that these scanners report in your own repository are not Dokstage vulnerabilities either.

## How Dokstage is hardened

Pipeline actions are pinned to commit SHAs and scanner images to digests, secrets are never passed on command lines, and the emailed log is scrubbed of known secret values. Self-hosted runners are the user's responsibility: use them only for private repositories, and do not run workflows from untrusted forks on them. Your project's dependencies run their install scripts during "Lint, typecheck and build", in the same job. Dokstage runs its scripts and your step files from a copy made before that step, so a dependency that rewrites `.dokstage/` cannot change what runs with secrets. This is not a hard boundary: that code can still write to the runner's temp folder or `GITHUB_ENV`, and a step that runs project code (such as `npm test`) exposes the secrets that step lists. Commit a lockfile, review dependency updates, and use ephemeral runners where you can. For the full picture, see [the Dokstage security model](Docs/ARCHITECTURE.md#security-model-secrets-pinning-and-trust).
