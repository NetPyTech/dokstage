---
name: dokstage
description: Set up, run and troubleshoot Dokstage, the open-source CLI that adds a checked staging CI/CD pipeline for Dokploy to a GitHub repository (secret and vulnerability scans, lint and build, your tests and migrations, deploy-and-wait, health check, email report). Use when the user wants to set up, configure or upgrade Dokstage or a Dokploy staging pipeline on GitHub Actions, add or move a pipeline step (tests, migrations, seeding), set up a self-hosted runner for it, or fix a failed Dokstage run or a `dokstage doctor` failure.
---

# Dokstage

Dokstage (https://github.com/NetPyTech/dokstage) is an npm CLI. `dokstage init` writes a GitHub Actions workflow and a `.dokstage/` folder into a repository and saves the settings as GitHub secrets and variables. From then on, every push to the staging branch is checked before Dokploy deploys it.

You help the user end to end: do everything you can yourself, and walk them through the parts only they can do. Keep it a conversation: say what you are about to do, one step at a time.

## Rules

- **Never ask the user to paste a secret, API key, password or token into this chat.** That covers the Dokploy API key, email passwords and API keys, database URLs and runner registration tokens. When one is needed, give the user the exact command and tell them to run it **in their own terminal**, in the same folder (commands that ask questions need a real terminal, so do not run them for the user). Never echo, log or write a secret into a file.
- Ask before you `git commit`, `git push`, run `dokstage init --force`, run `dokstage upgrade` while `git status` shows changes in `.github/workflows/dokstage-staging.yml` or `.dokstage/` (both overwrite those files), or delete anything.
- Check facts against the docs listed at the end instead of guessing; do not invent flags.
- Run Dokstage commands from the **repository root** (the folder with `.git`).

## 0. Update first

Do this every time, before anything else:

1. Run `dokstage --version` and `npm view dokstage version`.
2. If `dokstage` is missing or older: `npm install -g dokstage@latest`. If that fails with `EACCES`, use `npx dokstage@latest <command>` for every command below and tell the user (the permanent fix is in `Docs/DEVELOPMENT.md`).
3. Run `dokstage skill`. If it prints `updated` for this file, **read this skill again** before you continue: it changed.
4. In a repository that already has `.dokstage/VERSION`: if that version is older than the CLI, run `dokstage upgrade`, show the user `git diff`, and explain what changed (`Docs/UPGRADING.md`). If `dokstage upgrade` refuses because the files are newer than the CLI, update the CLI instead.

## How it works

- **Gate:** a push to any branch other than `STAGING_BRANCH` stops at a small gate job; nothing is scanned or deployed.
- **Config check first:** if a secret or variable is missing, nothing else runs.
- **Then the checks, all run even when one fails,** so one push shows every problem: Gitleaks and TruffleHog (secrets), OSV-Scanner (dependencies), Semgrep (code), Trivy (Docker/IaC), zizmor (workflows), lint, typecheck and build, and the user's `test` steps.
- **Only if every check passed:** `pre-deploy` steps (migrations), the Dokploy deploy (Dokstage triggers it and **waits** until Dokploy reports it done), `post-deploy` steps placed `after: deploy`, the health check, then `post-deploy` steps placed after the health check (the default).
- **Always:** an email report (Resend, Gmail or any SMTP server; optional).
- **Steps** are files in `.dokstage/steps/<name>.yml` placed at a position: `config-check`, `secrets-scan`, `security-scans`, `lint-build` (checks), `checks` (before the deploy), `deploy` (before the health check), `health-check`. `dokstage steps` prints the whole pipeline.
- **One app or several:** one Dokploy application uses the `DOKPLOY_APPLICATION_ID` secret and the `HEALTH_URL` variable; several applications of one Dokploy project (a frontend and a backend) use the `DOKPLOY_APPS` variable instead, each with its own folder and health URL. Apps deploy one at a time in the order given.
- The runner is GitHub-hosted (`ubuntu-latest`) or the user's own VM (a self-hosted runner, needed when Dokploy or the database is only reachable privately).

Details: `Docs/PIPELINE.md` (stages and what blocks a deploy), `Docs/ARCHITECTURE.md` (design and security).

## 1. Look at the repository

- `node --version` (must be 18 or newer), `git rev-parse --show-toplevel` (must be the current folder), `git remote get-url origin` (must be GitHub), `gh auth status` (the GitHub CLI must be installed and logged in; if not, the user runs `gh auth login`).
- Is Dokstage already here (`.dokstage/VERSION`, `.github/workflows/dokstage-staging.yml`)? Then skip to the step the user needs, starting with `dokstage doctor`.
- Find the app folders, the package manager (npm, pnpm, yarn) or Python project files, and how tests and migrations are run. You will need this for the questions below and for steps.

## 2. What only the user can do

Ask the user to do these, and wait for each:

- **Dokploy:** create the application(s) if needed, and turn **Auto Deploy off** for each one (otherwise Dokploy deploys before the checks run).
- **Dokploy API key:** Dokploy → Settings → Profile → API/CLI → create a key. It is typed into `init` later, in their terminal, never here.
- **Email (optional):** for Gmail, a Google app password (myaccount.google.com/apppasswords); for Resend, an API key and a verified sender. See `Docs/EMAIL.md`.
- **Admin rights on the GitHub repository** (to save secrets and see runners).

## 3. Set it up

1. Collect every answer that is **not** secret, from the repo and by asking: Dokploy project name, application name(s) exactly as in Dokploy, health URL(s) (must answer with a 2xx status; an API often returns 404 at `/`), staging branch (default `staging`), runner **label** (default `ubuntu-latest`; `init` refuses a self-hosted label that matches no registered runner, so if the VM's runner is not set up yet, either do section 4 first or keep `ubuntu-latest` here and set `STAGING_RUNNER` in section 4), and for several apps each app's folder. For email: the service (`resend`, `gmail`, `smtp` or `none`), sender and recipients, and the SMTP host and port. The full list of what `init` reads is in `Docs/SETUP.md` ("Every value init reads").
2. Show what would be written by running the dry run yourself (`dokstage init --dry-run` never contacts Dokploy, so placeholders stand in for the secrets): `DOKPLOY_URL=https://placeholder DOKPLOY_API_KEY=placeholder DOKPLOY_PROJECT='shop' DOKPLOY_APP='web' HEALTH_URL='https://staging.example.com/health' dokstage init --yes --dry-run`, with the real non-secret answers. If you add an email service, give its secret a placeholder too (`SMTP_PASSWORD=placeholder` for Gmail or SMTP, `RESEND_API_KEY=placeholder` for Resend), or `--yes` stops before printing anything. In PowerShell, set each value first (`$env:DOKPLOY_URL = "https://placeholder"`), run `dokstage init --yes --dry-run`, then remove the placeholders (`Remove-Item Env:DOKPLOY_URL`, and so on) before the real `init`.
3. Give the user **one command to run in their own terminal**, with the non-secret answers in front so `init` offers them as defaults and they only type the secrets. Do not add `--yes` (that would need the secrets in the environment). For example:

   ```bash
   DOKPLOY_PROJECT='shop' DOKPLOY_APP='web' HEALTH_URL='https://staging.example.com/health' STAGING_BRANCH='staging' STAGING_RUNNER='ubuntu-latest' MAIL_PROVIDER='gmail' SMTP_USER='ci@gmail.com' MAIL_TO='team@example.com' dokstage init
   ```

   On a re-run, or when the organization already sets them, leave out the values already saved in GitHub (such as `STAGING_BRANCH` and `STAGING_RUNNER`): `init` offers them, and a value in front of the command replaces them. Quote every value (an application name can contain spaces). For Gmail the sender is `SMTP_USER`. In PowerShell, set each value first (`$env:DOKPLOY_PROJECT = "shop"`) and then run `dokstage init`. For several apps: `DOKPLOY_APP=backend,frontend` plus `APP_DIR_BACKEND=...` and `HEALTH_URL_BACKEND=...` per app (see `Docs/SETUP.md`). If an application name exists in more than one Dokploy environment, add `DOKPLOY_ENVIRONMENT=staging`.
4. Read what they report back. Success includes the line `set GitHub secrets and variables on <owner>/<repo>`, followed by the next steps. Errors are explained in `Docs/TROUBLESHOOTING.md` (a Dokploy URL without its port, for example `:3000`, gives HTTP 404).
5. Optional: `gh variable set DEPLOY_TIMEOUT_MINUTES --body 20` if deploys take longer than 15 minutes.

## 4. Where it runs

- GitHub-hosted (`ubuntu-latest`): nothing to do.
- The user's own VM: walk them through `Docs/RUNNER.md` (Docker access for the runner user, register the runner with a **label**, install it as a service). The registration token comes from the GitHub page and goes straight into their terminal on the VM. Then `gh variable set STAGING_RUNNER --body <label>`. Several repositories on one VM: one runner per repository, also in `Docs/RUNNER.md`.

## 5. Check

Run `dokstage doctor`. Every line should start with `ok` or `skip`; explain each `FAIL` with `Docs/TROUBLESHOOTING.md`. `skip Dokploy check` is normal here (doctor needs `DOKPLOY_URL` and `DOKPLOY_API_KEY` in the shell; the user can export them in their own terminal and run it there). On a self-hosted runner VM, check Docker for the runner user with `sudo -iu github-runner docker info`. `dokstage doctor --on-runner` also checks Docker, but only for the user running it, and only on a VM where `gh` is logged in and the repository is cloned.

## 6. Steps: tests, migrations, seeding

You can do this part fully yourself:

1. `dokstage add <name> --after=<position>` (for example `dokstage add test --after=lint-build`, `dokstage add migrate --after=checks`, `dokstage add seed --after=health-check`). Names containing `migrat`, or with `seed`, `seeds`, `seeding` or `smoke` as a dash-separated word (`db-seed`, `api-smoke`), get the right default position. For anything else that changes data, pass `--after=checks` or later.
2. Replace the comments under `run:` with the real commands (they run from the repository root; `cd` into an app folder first). The pipeline refuses a step whose `run:` has only comments.
3. If it needs a secret, list it in the file (`secrets: [STAGING_DATABASE_URL]`) and have the user run `gh secret set STAGING_DATABASE_URL` in their terminal (it asks for the value). Values the running app needs go in Dokploy's Environment tab, not here.
4. `dokstage steps` shows the pipeline and reports any step the pipeline would reject. Move a step with `dokstage move <name> --after=<position>`.

Format, examples and cautions (migrations must be safe to run twice, a failed migration stops the deploy): `Docs/STEPS.md`.

## 7. Commit, push, follow the run

1. Ask first, then commit `.github/workflows/dokstage-staging.yml` and `.dokstage/` and push to the staging branch (or merge a pull request into it; opening the pull request alone does not deploy).
2. Follow the run: `gh run list --workflow dokstage-staging.yml --limit 1`, then `gh run watch <id>` and, if it fails, `gh run view <id> --log-failed`.
3. Explain each red stage with `Docs/TROUBLESHOOTING.md` and `Docs/PIPELINE.md`, fix what is in the code, and tell the user what they must do themselves (rotate a leaked key, change a Dokploy setting).

## Where to read more

Read only the doc you need. They are installed with the CLI in `$(npm root -g)/dokstage/Docs/`; otherwise read them at `https://github.com/NetPyTech/dokstage/blob/main/Docs/<file>`.

- `Docs/SETUP.md`: every command and flag, every secret and variable, every value `init` reads, what blocks a deploy, rotating the API key.
- `Docs/PIPELINE.md`: each stage, scanner exit codes, ignoring findings, known gaps.
- `Docs/STEPS.md`: step files, positions, secrets, examples.
- `Docs/RUNNER.md`: self-hosted runners, one or several repositories per VM.
- `Docs/EMAIL.md`: Resend, Gmail and SMTP setup.
- `Docs/TROUBLESHOOTING.md`: error messages and their fixes.
- `Docs/UPGRADING.md`: what changes between versions.
- `Docs/ARCHITECTURE.md`: how it is built and why, security model.
