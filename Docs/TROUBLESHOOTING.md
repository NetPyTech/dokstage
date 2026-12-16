# Troubleshooting Dokstage

Find the point where it fails; the sections follow the order you meet them: [init](#dokstage-init), [doctor](#dokstage-doctor), [the run does not start](#the-run-does-not-start), [the checks](#the-checks), [migrations and deploy](#migrations-deploy-and-health-check), [email](#email). Runner problems have their own table in [RUNNER.md](RUNNER.md#troubleshooting).

Every check runs even when one fails, so read the whole list in the email before you fix and push again.

## `dokstage init`

| Symptom | Cause and fix |
|---|---|
| `init` says `Could not reach Dokploy: ... HTTP 404` | The Dokploy URL is wrong, usually a missing port. Use `http://<server-ip>:3000` or your Dokploy domain |
| `installed pipeline is older and cannot deploy several applications` | Run `dokstage upgrade`, then `dokstage init` again |
| `give a health URL or "none"` | With several apps each needs an answer; `none` skips the check for that app |
| `folder "x" does not exist in this repo` | The question asks for the folder that holds the app's code (`backend`), not the Dokploy application name. `.` means the whole repository. Nothing was saved, so run `init` again |
| `Runner label "..." matches no runner` | You typed the runner's name. Type its label: [Runner name or label?](RUNNER.md#runner-name-or-label) |

## `dokstage doctor`

| Symptom | Cause and fix |
|---|---|
| `FAIL runner ... listing runners failed: gh: Not Found (HTTP 404)` | GitHub only lets repository admins list runners. It does not mean the runner is missing: run `dokstage doctor --skip-runner-check`, and ask an admin to check that the runner is **Idle** |
| `skip Dokploy check` | Normal. Export `DOKPLOY_URL` and `DOKPLOY_API_KEY` to have it checked |

## The run does not start

| Symptom | Cause and fix |
|---|---|
| The `gate` job fails | `STAGING_BRANCH` is unset |
| `staging` job skipped | You pushed a branch other than `STAGING_BRANCH`; expected |
| "Waiting for a runner to pick up this job" | No online runner has the label in `STAGING_RUNNER`. A runner name is not a label; see [RUNNER.md](RUNNER.md) |
| `fatal: No url found for submodule path 'X'` during checkout | A nested repository was committed by accident (a gitlink with no `.gitmodules` entry): `git rm --cached -- X` and add it to `.gitignore` |
| `Missing X` in the first stage | Set that secret or variable ([the list](SETUP.md#secrets-and-variables)) |

## The checks

| Symptom | Cause and fix |
|---|---|
| `"..." changes data, and a "test" step now runs even when other checks fail` | An older step file. Run `dokstage move <name> --after=checks` ([UPGRADING.md](UPGRADING.md)) |
| `two files are named "..."` | You have both `<name>.yml` and `<name>.yaml`. Keep one |
| `run is empty` or a `file:line` error | Fix the named step file; `dokstage steps` lists them |
| Lint or build cannot find modules in an app folder | The folder is not in the root workspace and cannot install on its own: list it under `workspaces` (pnpm: `packages` in `pnpm-workspace.yaml`), or commit a lockfile in it |
| Scanner stage fails with "the tool failed to run" | Docker is missing or cannot pull the image, or the tool rejected a flag; read the stage log. This is not a finding |
| `every step must pass now: remove the "required" line` | An older step file has `required: false`. Delete the line |
| Workflow security fails on **your own** workflow files | zizmor reads every file in `.github/workflows`. Pin each action to a commit SHA, add `permissions: contents: read`, and set `persist-credentials: false` on checkout |
| Dependency, code or Docker scan fails | Every finding blocks. Fix it, or [record it in the scanner's ignore file](SETUP.md#scanners-what-blocks-a-deploy) |
| Secrets scan fails on old commits | Gitleaks reads the whole history. Rotate the key first, then see [PIPELINE.md](PIPELINE.md#neither-secret-scanner-is-complete) |
| `ruff` reports thousands of errors | Your project has no ruff configuration. Add a `ruff.toml` in that folder with the rules you want, for example `[lint]` then `select = ["F"]` |
| Next.js: `tsc` says `Cannot find name 'PageProps'` | Next.js creates that type during `next typegen` or a build. Make the lint script `next typegen && eslint` |
| `python3 -m venv` fails on your own runner | Install `python3-venv` on the VM |

## Migrations, deploy and health check

| Symptom | Cause and fix |
|---|---|
| A migration step cannot connect to the database | The **runner** must reach it. A Dokploy internal address usually works only inside Dokploy: use an address the runner can reach |
| `missing secret(s) NAME` | Add it: [Environment variables and secrets](STEPS.md#environment-variables-and-secrets) |
| Deploy stage times out | Raise `DEPLOY_TIMEOUT_MINUTES`; the run waits only for a deployment created after it triggered, so an old successful deploy never counts |
| `DEPLOY_TIMEOUT_MINUTES must be a positive number` | Use minutes such as `20`, not `20m` |
| Health check fails with `HTTP 404` | The health URL has no page there. Use a route that answers 2xx |

## Email

| Symptom | Cause and fix |
|---|---|
| No email, no failure | Email is skipped unless `MAIL_PROVIDER` (or an old `RESEND_API_KEY`) is set and the settings for that provider are complete; a send error or a missing setting is a `::warning::` in the Notify step, not a failure. Gmail: use an app password, not your normal password |

More: [EMAIL.md](EMAIL.md#if-no-email-arrives).
