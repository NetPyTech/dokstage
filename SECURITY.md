# Security policy

Dokstage installs a CI/CD pipeline that handles deployment credentials, so we take security reports seriously.

## Supported versions

Only the latest published release receives security fixes. Please upgrade (`npx dokstage@latest upgrade`) before reporting.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Use GitHub's private vulnerability reporting: open the repository's **Security** tab, choose **Report a vulnerability**, and describe the problem. Only the maintainers can see it.

Helpful details:

- what you found and which file or command is involved
- the Dokstage version (`dokstage --version`) and your Node version
- steps to reproduce, or a short proof of concept
- the impact you expect (for example, "a secret appears in the emailed log")
- please remove real credentials from anything you send

We aim to acknowledge a report within a few days and to keep you updated until it is fixed. We will credit you in the release notes unless you prefer otherwise.

## Scope

In scope: the CLI (`src/`, `bin/`), the generated workflow and the runtime scripts it installs (`templates/`), and how they handle secrets, logs and the commands they run.

Out of scope: vulnerabilities in the third-party tools Dokstage runs (Gitleaks, TruffleHog, OSV-Scanner, Semgrep, Trivy, zizmor), in Dokploy, or in GitHub Actions itself; report those to their own projects. Findings that these scanners report in your own repository are not Dokstage vulnerabilities either.

## Hardening notes

Pipeline actions are pinned to commit SHAs and scanner images to digests, secrets are never passed on command lines, and the log that is emailed is scrubbed of known secret values. Self-hosted runners are the user's responsibility: use them only for private repositories and do not run workflows from untrusted forks on them. See [Docs/ARCHITECTURE.md](Docs/ARCHITECTURE.md).
