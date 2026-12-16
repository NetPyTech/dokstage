# Troubleshooting Dokstage: error messages and how to fix them

This page lists the error messages you can meet while setting up and running Dokstage, with the cause and the fix for each. Search it for the exact text you see. The sections follow the order you meet them: [the command line](#command-line-errors-unknown-flag-and-unexpected-argument), [`dokstage init`](#dokstage-init-errors), [`dokstage doctor`](#what-does-a-fail-line-from-dokstage-doctor-mean), [the run does not start](#why-does-the-pipeline-not-start), [the checks](#why-does-a-check-fail), [deploy and health check](#why-does-the-dokploy-deploy-or-health-check-fail) and [email](#why-did-no-email-arrive). Runner problems have their own table in the [self-hosted runner guide](RUNNER.md#troubleshooting-self-hosted-runners).

Once the config check passes, every other check runs even when one fails, so read the whole list in the email (or the run) before you fix and push again. If the config check fails, nothing else runs: fix what it names first.

## Command-line errors: unknown flag and unexpected argument

Every `dokstage` command exits with `0` on success, `1` when something failed, and `2` when the command line itself is wrong (nothing is done then).

| Message | Cause and fix |
|---|---|
| `Unknown flag for "init": --dryrun. Valid flags: ...` | A typo in a flag. Use one of the flags the message lists, for example `--dry-run` |
| `unexpected argument for "init": staging` | The command got a word it does not take. Set values as environment variables or answer the questions instead |
| `--force does not take a value (use it as a plain flag)` | Write `--force`, not `--force=true`. Only `--after=<where>` takes a value |
| The usage text is printed | The command name is unknown or missing. Run `dokstage --help` |
| `The installed pipeline is older and cannot place steps. Run dokstage upgrade first.` | `dokstage add` or `dokstage move` found pipeline files from an older Dokstage. Run `dokstage upgrade`, commit, then run the command again ([how to upgrade Dokstage](UPGRADING.md)) |

## `dokstage init` errors

### GitHub and git

| Message | Cause and fix |
|---|---|
| `GitHub CLI (gh) not found` | Install the GitHub CLI from [cli.github.com](https://cli.github.com) |
| `gh is not logged in. Run: gh auth login` | Run `gh auth login`, then `gh auth status` to confirm |
| `Could not reach GitHub to check your login` | Your computer could not reach GitHub. Check the internet connection and try again |
| `Not inside a git work tree` | Run `dokstage` inside your project's git repository (clone it, or run `git init`) |
| `Run dokstage from the repository root (...)` | You are in a subfolder, and GitHub only reads workflows from the root. `cd` to the folder the message names |
| `No "origin" remote` or `origin is not a GitHub URL` | Dokstage finds the repository through `origin`. Run `git remote add origin https://github.com/<owner>/<repo>.git` |
| `setting secret ...` or `setting variable ... failed`, then `The files above were already written` | `gh` could not save a setting, usually because your account is not an admin of the repository. Ask an admin, then run `dokstage init` again: it is safe to repeat |
| `WARNING: ... is a gitlink with no .gitmodules entry` | A nested git repository was committed by accident, and checkout will fail on it. Run the `git rm --cached` command the warning prints and add the folder to `.gitignore` |

### Values and questions

| Message | Cause and fix |
|---|---|
| `--yes needs these environment variables: ...` | With `--yes` nothing is asked. Set every value the message lists ([Every value init reads](SETUP.md#every-value-init-reads)) |
| `DOKPLOY_URL must be a full URL starting with http:// or https://` | Include the scheme, for example `https://dokploy.example.com` or `http://<server-ip>:3000` |
| `WARNING: DOKPLOY_URL uses http://` | The Dokploy API key would travel unencrypted. Use `https://` if your Dokploy has a domain with a certificate |
| `give a health URL or "none"` | With several apps each needs an answer; `none` skips the check for that app |
| `folder "x" does not exist in this repo` | The question asks for the folder that holds the app's code (`backend`), not the Dokploy application name. `.` means the whole repository. Nothing was saved, so run `init` again |
| `application "x" is listed twice` | Give each application name once |
| `... would both read APP_DIR_X and HEALTH_URL_X; run init without --yes` | Two app names turn into the same environment variable name. Run `dokstage init` without `--yes` and answer the questions |
| `Could not read the variables already saved in GitHub` | `init` reads them with `gh api repos/<owner>/<repo>/actions/variables`, which needs admin access to the repository. Any run with `--yes` then stops, so it cannot reset your saved values to the defaults; without `--yes` it warns and offers the defaults. Check that the `gh api` command works, or run `dokstage init` without `--yes` |
| `The files here come from dokstage X, but this CLI is Y` | `.dokstage/VERSION` does not match this CLI. If the files are older, run `dokstage upgrade`, then `init` again. If they are newer, update the CLI (`npx dokstage@latest init`), or run `dokstage upgrade --force` to go back to this version |
| `installed pipeline is older and cannot deploy several applications` | Run `dokstage upgrade`, then `dokstage init` again |
| `MAIL_PROVIDER must be resend, gmail, smtp or none`, `... is required to email reports through ...`, `MAIL_TO has an invalid address` | An email setting is missing or wrong; the message names it. See [email setup for each service](EMAIL.md) |
| `skipped <file> (exists; use --force to overwrite)` | Normal on a second run: `init` keeps files that exist. To refresh them, use `dokstage upgrade` ([how to upgrade Dokstage](UPGRADING.md)) |

### Dokploy lookup

`init` looks up every application in Dokploy before it writes anything. The Dokploy API key is the one from Dokploy under **Settings → Profile → API/CLI**.

| Message | Cause and fix |
|---|---|
| `Dokploy lookup failed: ... HTTP 404` | The Dokploy URL is wrong, usually a missing port. Use `http://<server-ip>:3000` or your Dokploy domain |
| `Dokploy lookup failed: ... HTTP 401` (or `403`) | Dokploy rejected the API key. Create a new key in Dokploy and run `init` again |
| `Dokploy lookup failed: fetch failed (ECONNREFUSED)` or `(ENOTFOUND)` | Your computer cannot reach that address: a wrong host name or port, or Dokploy is not running |
| `Dokploy lookup failed: ... timed out after 15000ms` | Dokploy did not answer within 15 seconds. Check that the URL and port are right and the server is up |
| `... redirects to an https:// address. Set DOKPLOY_URL to the address it redirects to (use https://)` | The URL forwards somewhere else, often from `http://` to `https://`. The message shows only the scheme, so the Dokploy host stays out of logs. Open your `DOKPLOY_URL` in a browser to see where it lands, and use that address |
| `Unexpected response from Dokploy ... Check that DOKPLOY_URL points at your Dokploy instance` | The URL answers, but it is not the Dokploy API (for example your app's domain). Use the address you open the Dokploy dashboard with |
| `Dokploy application not found: <project>/<app>` | No application with that name in that project. List them with `dokstage dokploy apps` and copy the names exactly |
| `... exists in more than one environment ...` | The same app name is in several Dokploy environments (for example production and staging). Answer the environment question, or set `DOKPLOY_ENVIRONMENT` |
| `No environment given...` | The environment question was left empty. Type the environment name, or set `DOKPLOY_ENVIRONMENT` |
| `These applications are in different Dokploy environments` | Every app in one list must come from one environment. Check the names, or set `DOKPLOY_ENVIRONMENT` |

### Runner label

| Message | Cause and fix |
|---|---|
| `Runner label "..." matches no runner` | No runner registered to the repository or its organization has that label. You may have typed the runner's **name** (then `init` adds `is the NAME of a runner`), mistyped the label, or not registered the runner yet. `init` prints the labels it found. Full list of causes and fixes: [the self-hosted runner guide](RUNNER.md#troubleshooting-self-hosted-runners). To save the label before the runner exists, add `--skip-runner-check` |
| `WARNING: could not verify the runner label` | `gh` could not list the runners (it needs admin access). `init` carries on; check by hand that the runner has that label |

## What does a FAIL line from `dokstage doctor` mean?

`dokstage doctor` prints one line per check: `ok`, `skip` or `FAIL`. It exits with `1` if any line is `FAIL`; `skip` lines do not count.

| Line | Cause and fix |
|---|---|
| `FAIL dokstage installed - run: dokstage init` | The workflow or `.dokstage/VERSION` is missing. Run `dokstage init`, or run `doctor` from the repository root |
| `FAIL GitHub access - ...` | The same problems as [GitHub and git](#github-and-git) above |
| `FAIL secret NAME - missing` or `FAIL variable NAME - missing` | Run `dokstage init` again, or set it by hand ([the list](SETUP.md#secrets-and-variables)) |
| `FAIL variable DOKPLOY_APPS - ...` | The saved list of apps is broken. Run `dokstage init` again with the full list |
| `FAIL workflow supports several apps - run: dokstage upgrade` | The installed workflow is too old for several apps. Run `dokstage upgrade`, commit and push |
| `FAIL installed files match this CLI` | `.dokstage/VERSION` differs from `dokstage --version`. Run `dokstage upgrade` if the CLI is newer, or update the CLI if the repository is newer ([how to upgrade Dokstage](UPGRADING.md)) |
| `FAIL Dokploy reachable - ...` | The same causes as [Dokploy lookup](#dokploy-lookup) above |
| `FAIL Dokploy application id - not found in Dokploy` or `FAIL Dokploy application <name>` | The application was deleted or recreated in Dokploy, so its ID changed. Run `dokstage init` again |
| `FAIL runner "..." - no runner has this label` | See [Runner label](#runner-label) above |
| `FAIL runner "..." - <name> is offline` | The runner's service is stopped or its VM cannot reach GitHub ([runner guide](RUNNER.md#troubleshooting-self-hosted-runners)) |
| `FAIL runner ... listing runners failed: gh: Not Found (HTTP 404)` | GitHub only lets repository admins list runners. It does not mean the runner is missing: run `dokstage doctor --skip-runner-check`, and ask an admin to check that the runner is **Idle** |
| `FAIL git submodule entries` | A nested git repository was committed by accident. Run the `git rm --cached` command doctor prints |
| `FAIL step files - ...` | A step file has an error at the file and line shown. Fix it; `dokstage steps` shows the result |
| `skip Dokploy check` | Normal. To have Dokploy checked, export `DOKPLOY_URL` and `DOKPLOY_API_KEY` in your own terminal and run `doctor` again |
| `skip docker` | Normal. `doctor` cannot see the runner's Docker from your computer. On the runner VM run `sudo -iu github-runner docker info` |

## Why does the pipeline not start?

| Symptom | Cause and fix |
|---|---|
| No run appears in the **Actions** tab | The workflow file must be committed and pushed: `git add .github .dokstage`, commit, push. Also check that Actions is enabled under **Settings → Actions → General** |
| The `gate` job fails with `Repository variable STAGING_BRANCH is not set` | Run `dokstage init`, or `gh variable set STAGING_BRANCH --body staging` |
| `staging` job skipped | You pushed a branch other than `STAGING_BRANCH`. This is expected: only the staging branch deploys |
| "Waiting for a runner to pick up this job" | No online runner has the label in `STAGING_RUNNER`. A runner name is not a label; see [Runner name or label?](RUNNER.md#runner-name-or-label) |
| `fatal: No url found for submodule path 'X'` during checkout | A nested repository was committed by accident (a gitlink with no `.gitmodules` entry): `git rm --cached -- X` and add it to `.gitignore` |
| `Missing X` in the Config check | Set that secret or variable ([the list](SETUP.md#secrets-and-variables)) |
| The Config check fails with `DEPLOY_TIMEOUT_MINUTES must be a positive number` | Use minutes such as `20`, not `20m` |
| Config check warns that the deploy could take up to N minutes | `DEPLOY_TIMEOUT_MINUTES` (times the number of apps, which deploy one after another) is 45 or more, and the job stops at 60 minutes. Lower the timeout or split the apps |

## Why does a check fail?

| Symptom | Cause and fix |
|---|---|
| A scanner stage fails with `the tool failed to run (exit N); this is not a scan result` | Docker is missing or cannot pull the image, or the tool crashed. Read the stage log. On your own runner, check `sudo -iu github-runner docker info` |
| Dependency, code or Docker scan fails | Each scanner blocks at its own level: any OSV-Scanner vulnerability, a Semgrep ERROR, a Trivy HIGH or CRITICAL. Findings in the `Semgrep report` stage are only listed, and a crash of that stage is marked failed but does not block the deploy. Fix it, or [record it in the scanner's ignore file](SETUP.md#scanners-what-blocks-a-deploy) |
| Secrets scan fails on old commits | Gitleaks reads the whole git history. Rotate the key first, then [allowlist the old commits or rewrite history](PIPELINE.md#gitleaks-secret-scanning-of-the-whole-git-history) |
| Workflow security fails on **your own** workflow files | zizmor reads every file in `.github/workflows`. Pin each action to a commit SHA, add `permissions: contents: read`, and set `persist-credentials: false` on checkout |
| `repo root: install failed` (or `<dir>: install failed`) | The dependency install failed. The pipeline uses `npm ci` (or pnpm and yarn with a frozen lockfile: `--immutable` for Yarn 2+, `--frozen-lockfile` for Yarn 1), which fails when the lockfile does not match `package.json`. Run the install on your computer, commit the updated lockfile and push |
| pnpm or yarn is the wrong version, or Yarn 1 runs for a Yarn 2+ project | Without a `packageManager` field in `package.json`, corepack picks a default version (for yarn, Yarn 1). Pin it, for example `"packageManager": "yarn@4.5.0"` |
| `<dir>: folder not found` in Lint, typecheck and build | An app folder in `DOKPLOY_APPS` does not exist (renamed or not committed). The other folders are still checked; fix the list with `dokstage init` |
| Lint or build cannot find modules in an app folder | The folder is not in the root workspace and cannot install on its own: list it under `workspaces` (pnpm: `packages` in `pnpm-workspace.yaml`), or commit a lockfile in it |
| `tsconfig.json found but typescript is not installed` | A warning: the typecheck was skipped. Add `typescript` to `devDependencies` |
| `ruff` reports thousands of errors | Your project has no ruff configuration. Add a `ruff.toml` in that folder with the rules you want, for example `[lint]` then `select = ["F"]` |
| Next.js: `tsc` says `Cannot find name 'PageProps'` | Next.js creates that type during `next typegen` or a build. Make the lint script `next typegen && eslint` |
| `python3 -m venv` fails on your own runner | Install `python3-venv` on the VM |
| `✖ <file> failed (exit N)` | One of your own steps failed. Its output is just above this line in the log |
| `a background process it started is still running; its later output is not shown` | A step started something with `&` (such as `npm start &` before end-to-end tests). The stage ends 2 seconds after its command exits, and its output pipe is closed, so the process can stop when it next prints. Start and stop it within the same step |
| `"..." changes data, and a "test" step now runs even when other checks fail` | An older step file (reported by the Config check, which stops the run). Run `dokstage move <name> --after=checks` ([how to upgrade Dokstage](UPGRADING.md#upgrade-from-02-to-03-what-changed)) |
| `every step must pass now: remove the "required" line` | An older step file has `required: false` (reported by the Config check, which stops the run). Delete the line |
| `two files are named "..."` | You have both `<name>.yml` and `<name>.yaml` (reported by the Config check, which stops the run). Keep one |
| `run is empty` or another `file:line` error | Reported by the Config check, which stops the run. Fix the named step file ([custom steps guide](STEPS.md)); `dokstage steps` lists your steps |

## Why does the Dokploy deploy or health check fail?

| Symptom | Cause and fix |
|---|---|
| Staging was updated even though the checks failed | **Auto Deploy** is on for the application in Dokploy, so Dokploy deploys on every push by itself. Turn it off in Dokploy |
| A migration step cannot connect to the database | The **runner** must reach it. A Dokploy internal address usually works only inside Dokploy: use an address the runner can reach |
| `missing secret(s) NAME` | A step asks for a secret that is not set. Add it: [Environment variables and secrets](STEPS.md#environment-variables-and-secrets) |
| `Dokploy ... failed: HTTP 401` (or `403`) in the deploy stage | The Dokploy API key was deleted or rotated. [Save the new key](SETUP.md#rotating-the-dokploy-api-key) with `gh secret set DOKPLOY_API_KEY` |
| `fetch failed (ENOTFOUND)`, `(ECONNREFUSED)` or `(ETIMEDOUT)` in the deploy stage | The runner cannot reach `DOKPLOY_URL`. A GitHub-hosted runner cannot reach a private network: use a [self-hosted runner](RUNNER.md) |
| `Deployment ... finished with status: error` | Dokploy started the build and it failed. Open the deployment's log in Dokploy |
| The email says `CANCELLED` | The job was cancelled by hand or hit its 60-minute limit. The email names the stage that was running |

### Why does the deploy step time out?

The message is `Timed out waiting for a new deployment of application ...`. Dokstage waits up to `DEPLOY_TIMEOUT_MINUTES` (default 15) for a deployment created after it triggered one, so an older successful deploy never counts.

- **`Saw N new deployment(s) that had not finished`**: the build is slower than the timeout. Raise it, for example `gh variable set DEPLOY_TIMEOUT_MINUTES --body 25`.
- **`No new deployment appeared`**: Dokploy accepted the request but did not start a deployment. Check the application's deployments list in Dokploy, for example for a queue that is stuck.

### Why does the health check fail?

The message is `... did not become healthy in time (last result: ...)`. The health check tries the URL 30 times, 2 seconds apart, and passes on the first 2xx answer.

- **`HTTP 404`**: there is no page at that URL. Use a route that answers 2xx.
- **`HTTP 502` or `503`**: the app did not start, or is still starting. Read the app's logs in Dokploy.
- **`fetch failed (ENOTFOUND)` or `(ECONNREFUSED)`**: the runner cannot reach the URL. Check the domain, or use a [self-hosted runner](RUNNER.md) for a private address.

## Why did no email arrive?

| Symptom | Cause and fix |
|---|---|
| A push got no run report, after several quick pushes | Expected. GitHub keeps one pending run per branch (`dokstage-<ref>`, `cancel-in-progress: false`), so a queued run replaced by a newer push is cancelled before it starts and sends nothing. The newest run covers those commits and reports |
| No email, no failure | Email is skipped unless `MAIL_PROVIDER` (or an old `RESEND_API_KEY`) is set and the settings for that provider are complete; a send error or a missing setting is a `::warning::` in the Notify step, not a failure. Gmail: use an app password, not your normal password |

Every Notify message and its fix: [If no email arrives](EMAIL.md#if-no-email-arrives).
