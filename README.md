<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/logo-dark.svg">
  <img src="https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/logo.svg" alt="Dokstage" width="380">
</picture>
<h1 align="center">Dokstage: staging CI/CD for Dokploy with GitHub Actions</h1>
</div>

**Dokstage** is a free, open-source command-line tool that adds a **staging CI/CD pipeline for [Dokploy](https://dokploy.com)** to a GitHub repository. It is for developers and teams who self-host apps on Dokploy and keep their code on GitHub. After setup, every push to your `staging` branch is **scanned for secrets and vulnerabilities, built, deployed to Dokploy, health-checked, and reported by email**, all inside GitHub Actions. It works with any language (Node.js, Python, Go, PHP, Docker and more): it only writes files and calls APIs, and it never touches your application code. Nothing is hard-coded; every URL and key comes from GitHub secrets and variables.

https://github.com/user-attachments/assets/39241c5d-3315-4f7d-8b7e-79f6584eaf08

## Quick start

Once you have the [prerequisites](#what-you-need-before-you-start) (a Dokploy app with Auto Deploy off, Node.js 18 or newer, the GitHub CLI), setup is three commands. Each is explained in the steps below.

```bash
npm install -g dokstage     # 1. install Dokstage
gh auth login               # 2. log in to GitHub (needs the GitHub CLI)
dokstage init               # 3. run inside your project; answer the questions
```

Then [choose where the pipeline runs](#step-4-choose-where-it-runs), [check the setup](#step-5-check-the-setup-with-dokstage-doctor) and [push to staging](#step-6-push-or-merge-to-staging-and-watch-the-run). The whole setup at a glance:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/setup-flow-dark.svg">
    <img src="https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/setup-flow.svg" alt="Dokstage setup flow: before you start (a Dokploy app with Auto Deploy off, Node.js 18 or newer, a GitHub repo you administer), then 1 install Dokstage, 2 log in to GitHub, 3 connect your repo with dokstage init, 4 choose where it runs (GitHub-hosted needs nothing, or set up a runner on your own VM), 5 check with dokstage doctor, 6 push or merge to staging, then 7 optionally add tests and migrations. A red run means open the failed stage." width="100%">
  </picture>
</p>

## Quick start with your AI coding agent

Using Claude Code, Codex, Cursor, Copilot, Gemini CLI or another coding agent? Open it in your project and paste this. The agent installs the `dokstage` skill, does what it can, and tells you what to do yourself (you type secrets in your own terminal, never in the chat):

```text
Set up Dokstage (https://github.com/NetPyTech/dokstage) in this repository. First run `npx dokstage@latest skill`, then read the dokstage skill it installs and follow it. Never ask me to paste a secret into this chat: tell me when to type it in my terminal.
```

`dokstage skill` puts the skill in `~/.agents/skills/` and `~/.claude/skills/`, which most agents read. Kiro: `mkdir -p .kiro/skills && cp -r ~/.agents/skills/dokstage .kiro/skills/`. Or install it with `npx skills add NetPyTech/dokstage`.

## Contents

- [Quick start with your AI coding agent](#quick-start-with-your-ai-coding-agent)
- [Why use Dokstage instead of Dokploy Auto Deploy](#why-use-dokstage-instead-of-dokploy-auto-deploy)
- [What you need before you start](#what-you-need-before-you-start) · [Supported platforms](#supported-platforms)
- [Step 1: Install Dokstage](#step-1-install-dokstage)
- [Step 2: Install the GitHub CLI and log in](#step-2-install-the-github-cli-and-log-in)
- [Step 3: Connect your repository to Dokploy](#step-3-connect-your-repository-to-dokploy)
- [Step 4: Choose where it runs (GitHub-hosted or self-hosted runner)](#step-4-choose-where-it-runs)
- [Step 5: Check the setup with dokstage doctor](#step-5-check-the-setup-with-dokstage-doctor)
- [Step 6: Push or merge to staging](#step-6-push-or-merge-to-staging-and-watch-the-run) · [Troubleshooting a failed run](#troubleshooting-a-failed-run)
- [Step 7: Add tests, migrations and custom steps](#step-7-add-tests-migrations-and-custom-steps-optional)
- [What next](#what-next)
- [How it works](#how-it-works-the-staging-pipeline-stage-by-stage) · [Commands](#cli-commands-and-flags) · [Secrets and variables](#github-secrets-and-variables) · [Email reports](#email-reports-resend-gmail-or-smtp) · [Security](#security) · [FAQ](#faq) · [Uninstall](#uninstall)

## Why use Dokstage instead of Dokploy Auto Deploy

Dokploy can deploy a branch on every push (its **Auto Deploy** setting), but that deploys at once, before anything has checked the code. Dokstage puts a checked path in front of the deploy:

|                                    | Dokploy Auto Deploy alone      | With Dokstage                                                                        |
| ---------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------ |
| **When it deploys**          | On every push, immediately     | Only after every check passes: the scanners, lint and build, and your tests          |
| **Checks before the deploy** | None                           | Secrets, dependencies, code, Docker and infrastructure files, workflow files         |
| **Result of the deploy**     | Shown in the Dokploy dashboard | The run waits for Dokploy to finish, fails if the deploy fails, then checks your URL |

What you get:

- **Six security scanners**, pinned and run for you: Gitleaks and TruffleHog (secret scanning), OSV-Scanner (dependencies), Semgrep (code), Trivy (Docker and infrastructure files) and zizmor (GitHub Actions workflows).
- **A verified deploy:** it triggers Dokploy through its API and waits until the deployment is `done` or `error`. One app, or [several from one repo](Docs/SETUP.md#several-applications-in-one-repo).
- **A health check** of your staging URL, and an **email report** (through Resend, Gmail or any SMTP server) with the result of every stage and the errors.
- **Your own steps** for tests, database migrations and seeding, added with `dokstage add` and placed where you want them.
- **GitHub-hosted or your own runner** (the machine that runs the pipeline), including several repositories on one VM.
- **No secrets in files:** keys are saved as GitHub secrets. No runtime dependencies, MIT license.

## What you need before you start

- A **GitHub repository** that you can administer (to set secrets and variables).
- A **Dokploy** application that already deploys from your staging branch, and a Dokploy **API key**. Dokstage triggers and checks that deploy; it does not create the application.
- **Dokploy's Auto Deploy turned off** for that application (in Dokploy, the application's Git settings). If it is on, Dokploy deploys every push immediately, before the pipeline's scans have finished. Dokstage does the deploy itself, after the checks pass.
- **Node.js 18 or newer** on your computer (`node --version` to check). Get it at [nodejs.org](https://nodejs.org).
- The **GitHub CLI** (`gh`). [Step 2](#step-2-install-the-github-cli-and-log-in) shows how to install it.

## Supported platforms

|                                                 |       Linux       | macOS | Windows |
| ----------------------------------------------- | :----------------: | :---: | :-----: |
| **Dokstage** (runs on your computer)      |        yes        |  yes  |   yes   |
| **GitHub CLI** (`gh`)                   |        yes        |  yes  |   yes   |
| **Your own runner VM** (optional, Step 4) | yes (any Linux VM) |  no  |   no   |
| **GitHub-hosted runner** (default)        | `ubuntu-latest` |  n/a  |   n/a   |

On Windows use PowerShell or Windows Terminal. If something does not work on your system, please [open an issue](https://github.com/NetPyTech/dokstage/issues).

## Step 1: Install Dokstage

```bash
# Recommended: install globally with npm. You get the plain `dokstage` command everywhere.
npm install -g dokstage

# No install: try it, or always run the latest. Put `npx` in front of every `dokstage` command below.
npx dokstage --version
```

<details>
<summary><strong>Other ways to install Dokstage</strong> (in your project, from GitHub, from source)</summary>

```bash
# In your project: pin one version for the whole team (Node projects). Then use `npx dokstage ...`.
npm install --save-dev dokstage

# From GitHub: get the newest code, or use it before an npm release.
npx github:NetPyTech/dokstage --version

# From source: for changing Dokstage itself (EACCES: see the note below). Remove later with `npm unlink -g dokstage`.
git clone https://github.com/NetPyTech/dokstage.git
cd dokstage
npm link
```

</details>

If `npm install -g` or `npm link` fails with `EACCES`, do not use `sudo`: use `npx dokstage ...`, or [give npm a global folder you own](Docs/DEVELOPMENT.md#set-up-a-local-development-environment). All of the ways above give the same commands, so pick one. Check it with `dokstage --version`.

## Step 2: Install the GitHub CLI and log in

Dokstage uses the [GitHub CLI](https://cli.github.com) (`gh`) to save your secrets and settings in GitHub, so it never writes your API key to a file. It is the **same tool and the same commands on every operating system**. Only the installer differs:

| Your computer     | Install `gh`                                                                                                                                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **macOS**   | `brew install gh` ([Homebrew](https://brew.sh))                                                                                                                                                                  |
| **Windows** | `winget install --id GitHub.cli`, then open a **new** terminal window                                                                                                                                     |
| **Linux**   | Follow the steps for your distribution at [cli.github.com](https://cli.github.com) (Debian and Ubuntu add GitHub's package repository first; Fedora: `sudo dnf install gh`; Arch: `sudo pacman -S github-cli`) |

Then log in. You do this **once per computer**, not once per project:

```bash
gh auth login
gh auth status
```

`gh auth login` asks a few questions: choose **GitHub.com**, **HTTPS**, and **Login with a web browser**.

**You should see:** `gh auth status` says `Logged in to github.com`.

## Step 3: Connect your repository to Dokploy

Open a terminal **in the root folder of your project** (the folder that contains `.git`). It needs a git remote called `origin` that points to GitHub.

```bash
dokstage init
```

`init` asks you a few questions. Press Enter to accept a default:

| Question                               | Answer                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dokploy URL                            | The address you open Dokploy at, **with its port if it has one**: `https://dokploy.example.com`, or `http://<server-ip>:3000` if you reach it by IP (without `:3000` you get `404`)                                                                                                                      |
| Dokploy API key                        | In Dokploy: **Settings → Profile → API/CLI** → create a key (typing is hidden)                                                                                                                                                                                                                                |
| Dokploy project name, application name | Exactly as shown in Dokploy. For [several apps](#several-applications-in-one-repository-frontend-backend-and-more), list the names with commas                                                                                                                                                                          |
| Staging health URL                     | Asked only for one app. A URL of your staging app that answers with a 2xx status. A home page is fine; an API often answers `404` at `/`, so use a route that works                                                                                                                                                |
| Staging branch                         | The branch that deploys (default `staging`)                                                                                                                                                                                                                                                                          |
| Runner label                           | The runner's **label, not its name**. Press Enter for `ubuntu-latest` (GitHub-hosted). Using your own VM? Press Enter now and set its label in Step 4 (item 7). If the runner is already registered, type its label, for example `staging` (see [Runner name or label?](Docs/RUNNER.md#runner-name-or-label)) |
| Email service                          | `resend`, `gmail`, `smtp` or `none`. Leave blank to skip email (or to keep what you set before). Dokstage then asks only what that service needs: see [Email reports](#email-reports-resend-gmail-or-smtp)                                                                                                      |

Want to look first without changing anything? Run `dokstage init --dry-run`.

`init` finds your Dokploy application, writes `.github/workflows/dokstage-staging.yml` and a `.dokstage/` folder into your project, and saves the secrets and settings in GitHub.

**You should see:** lines starting with `wrote`, then `set GitHub secrets and variables on <owner>/<repo>`.

<details>
<summary><strong>Without questions (for scripts)</strong></summary>

Set the answers as environment variables, then add `--yes`.

macOS and Linux:

```bash
export DOKPLOY_URL=https://dokploy.example.com
export DOKPLOY_API_KEY=your-api-key
export DOKPLOY_PROJECT=my-project
export DOKPLOY_APP=my-app
export HEALTH_URL=https://staging.example.com/health
dokstage init --yes
```

Windows (PowerShell):

```powershell
$env:DOKPLOY_URL = "https://dokploy.example.com"
$env:DOKPLOY_API_KEY = "your-api-key"
$env:DOKPLOY_PROJECT = "my-project"
$env:DOKPLOY_APP = "my-app"
$env:HEALTH_URL = "https://staging.example.com/health"
dokstage init --yes
```

If one application name exists in two Dokploy environments (for example `production` and `staging`), `init` stops and asks you to also set `DOKPLOY_ENVIRONMENT=staging`. It never guesses. For email reports also set `MAIL_PROVIDER` (`resend`, `gmail` or `smtp`) and that service's settings. See [every value init reads, with its default](Docs/SETUP.md#every-value-init-reads).

</details>

**More detail:** see [all init flags](#cli-commands-and-flags), [every GitHub secret and variable init saves](Docs/SETUP.md#secrets-and-variables) and [fixes for common setup errors](Docs/TROUBLESHOOTING.md#dokstage-init-errors).

### Several applications in one repository (frontend, backend and more)

One repository can deploy several Dokploy applications of **one project**. Run `dokstage init` once and give all their names, separated by commas:

```
Dokploy project name: stage
Dokploy application name (several in one repo: comma separated): backend, frontend
```

`init` then asks two things for each application:

```
backend: folder in this repo (. = the whole repo): backend
backend: health URL to check after deploy (or "none"): https://api.staging.example.com/health
```

- **Folder** is where that app's code is in your repository (`backend`, `apps/web`), not its Dokploy name.
- **Health URL** must answer 2xx. Type `none` for a background service.
- Turn **Auto Deploy off for every one** of them in Dokploy.
- Apps deploy one at a time **in the order you typed**, so put the backend first. A failed deploy stops the rest.

**Add or remove an application later:** run `dokstage init` again with the full list of names. Your saved names, folders and health URLs are offered as defaults. If Dokstage was set up here by an older version, run `dokstage upgrade` first. Then commit and push.

Setup without questions, and the limits: [several applications in one repo](Docs/SETUP.md#several-applications-in-one-repo).

## Step 4: Choose where it runs

The **runner** is the machine that runs your pipeline.

- **GitHub-hosted (the default): nothing to do.** GitHub lends you a fresh machine for every run. Use this if Dokploy and your health URL can be reached from the internet. **Skip to Step 5.**
- **Your own VM (self-hosted).** Use this if staging is on a private network, or you want faster builds. Follow 4a (one repository) or 4b (several repositories on one VM).

### 4a. Self-hosted runner on your own VM (one repository)

You need any Linux VM, `sudo`, and admin access to the GitHub repository. The commands below use Ubuntu or Debian (22.04 or 24.04 work well); on another distribution only the package-install lines differ.

> Use self-hosted runners for **private repositories only**. A pull request from a stranger could run code on your machine.

**1. Prepare the VM.**

```bash
sudo apt-get update && sudo apt-get install -y curl git docker.io
sudo useradd -m -s /bin/bash github-runner
sudo usermod -aG docker github-runner
```

You do not need to install Node on the VM. The pipeline installs it. If your project is Python, also run `sudo apt-get install -y python3 python3-venv`: the lint stage creates a virtual environment, and a minimal Ubuntu or Debian VM cannot do that without `python3-venv`.

**2. Make a folder for this repository's runner.** One folder per runner, always.

```bash
sudo mkdir -p /opt/runners/<my-app>
sudo chown -R github-runner:github-runner /opt/runners
sudo -iu github-runner          # become the runner user
cd /opt/runners/<my-app>
```

**3. Download the runner.** In GitHub open your repository: **Settings → Actions → Runners → New self-hosted runner → Linux**. Copy the **Download** commands from that page and run them in your folder. (Copy them from the page, not from here: the version changes. Pick the download that matches your VM: run `uname -m` and choose **x64** for `x86_64`, or **ARM64** for `aarch64`.) **Skip the first line** (`mkdir actions-runner && cd actions-runner`): you are already in your folder, and running it would put the runner one level deeper, where the later steps will not find it.

**You should see:** `config.sh`, `run.sh` and `svc.sh` in the folder.

**4. Register it.** On the same GitHub page, under **Configure**, GitHub shows a ready-made `config.sh` line with your repository URL and a fresh token already filled in. Copy it. The token expires in about an hour, so use it now. Then add three flags to the end of that line (`--unattended` stops it asking questions, `--name` must be unique, `--labels staging` is the label Dokstage will use):

```bash
# GitHub shows this (copy it from the page; do not type the token by hand):
./config.sh --url https://github.com/<owner>/<repo> --token <TOKEN>

# Run it with the three flags added at the end:
./config.sh --url https://github.com/<owner>/<repo> --token <TOKEN> --unattended --name <my-app>-runner --labels staging
```

**You should see:** `Runner successfully added`.

**5. Test it once.**

```bash
./run.sh
```

**You should see:** `Listening for Jobs`, and the runner shown as **Idle** in **Settings → Actions → Runners**. Press Ctrl+C.

**6. Make it start by itself (as a service).**

```bash
exit                               # leave the runner user
cd /opt/runners/<my-app>
sudo ./svc.sh install github-runner
sudo ./svc.sh start
sudo ./svc.sh status
```

**You should see:** `active (running)`.

**7. Tell Dokstage to use it.** Give it the runner's **label** (`staging`, what you passed to `--labels`), **not the runner name** (`<my-app>-runner`, what the Runners page lists). [Name or label?](Docs/RUNNER.md#runner-name-or-label) Run this **on your own computer, inside your project folder** (the runner folder is not a git repository):

```bash
gh variable set STAGING_RUNNER --body staging
```

### 4b. Several repositories on one runner VM

One VM can serve several repositories. The rule is simple:

> **One runner per repository, and one folder per runner.**

So for three repositories you repeat 4a three times, each time in its own folder:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/runner-flow-dark.svg">
    <img src="https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/runner-flow.svg" alt="Several repositories on one Linux VM: each repository (for example acme/api, acme/web, acme/worker) has its own runner in its own folder under /opt/runners and its own service. The runners share the VM's CPU, memory, disk and Docker, and share one trust boundary because they run as the same Unix user. Each runner runs one job at a time." width="100%">
  </picture>
</p>

<details>
<summary><strong>Same layout as text</strong></summary>

```
/opt/runners/
├── api/      registered to  acme/api      (name: vm1-api)
├── web/      registered to  acme/web      (name: vm1-web)
└── worker/   registered to  acme/worker   (name: vm1-worker)
```

</details>

For each repository:

1. Create its own folder and download a **fresh** runner into it. Never copy a folder that is already set up.
2. Get a **fresh token** from **that repository's** own Settings page. A token works only for its repository.
3. Use a **unique name** and that repository's URL in `config.sh`. You can use the same label (`staging`) in all of them.
4. Run `sudo ./svc.sh install github-runner` **inside that folder**, so each runner is its own service.
5. In each repository, on your own computer inside that project's folder, run `gh variable set STAGING_RUNNER --body staging`.

Each runner does **one job at a time**, so three runners can run three jobs in parallel. They share the VM's CPU, memory, disk and Docker. Plan about 2 CPU and 4 GB of memory per runner (a guide, not a measurement).

> **Trust:** all the runners on one VM run as the same user, so they share one **trust boundary**. A job in one repository can read the other runners' folders and secrets. Put only repositories whose writers you trust equally on one VM; use one VM per group of repositories that should be kept apart.

Repositories in one GitHub **organization** can instead share a single organization runner. More about that, keeping runners healthy, removing them, and fixing problems: the **[self-hosted runner guide](Docs/RUNNER.md)**.

## Step 5: Check the setup with dokstage doctor

```bash
dokstage doctor
```

**You should see:** every line starts with `ok` or `skip`. A `FAIL` line says exactly what to fix:

| If you see                                                                  | Do this                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FAIL secret ...` or `FAIL variable ...`                                | Run `dokstage init` again.                                                                                                                                                                                                                                                                                                             |
| `FAIL runner "staging" - no runner has this label`, or `... is offline` | Check the label and the runner service ([Step 4](#step-4-choose-where-it-runs)).                                                                                                                                                                                                                                                          |
| `FAIL runner ... listing runners failed`                                  | You are not a repository admin, so GitHub hides the runners. Use `dokstage doctor --skip-runner-check`.                                                                                                                                                                                                                                |
| `FAIL installed files match this CLI`                                     | Your `dokstage` and the repository's `.dokstage/` files are different versions. If the CLI is newer, run `dokstage upgrade`; if the files are newer, update the CLI.                                                                                                                                                               |
| `FAIL git submodule entries`                                              | A folder with its own `.git` was added by mistake. Run the `git rm --cached` command it prints.                                                                                                                                                                                                                                      |
| `skip Dokploy check`                                                      | Normal. Doctor can only reach Dokploy if `DOKPLOY_URL` and `DOKPLOY_API_KEY` are set in your shell (it cannot read the stored secrets back).                                                                                                                                                                                         |
| `skip docker`                                                             | Normal, and only shown when you use your own runner. To check Docker, run `sudo -iu github-runner docker info` on the runner VM: it succeeds only if the runner user can use Docker. (Doctor's own hint, `--on-runner`, needs `gh` and a clone on the VM and checks your user; the command above checks the runner user directly.) |

## Step 6: Push or merge to staging and watch the run

The pipeline runs whenever a commit lands on your staging branch, so either way works. Push straight to it:

```bash
git switch -c staging        # skip if you are already on it; if it exists: git switch staging
git add .github .dokstage
git commit -m "Add dokstage staging pipeline"
git push origin staging
```

Or put the same commit on a branch, open a pull request, and **merge it into `staging`**. A merge is a push to `staging`, so the pipeline runs the same way. (Opening the pull request alone does not deploy.)

Then open your repository's **Actions** tab and click the newest **Dokstage pipeline** run.

**You should see:** a green run that ends with the deploy to Dokploy, the health check and the email report. Your app in Dokploy now runs the new commit. [How it works](#how-it-works-the-staging-pipeline-stage-by-stage) lists every stage in order.

To run the pipeline again without a new commit, open **Actions → Dokstage pipeline → Run workflow** and pick your staging branch. (GitHub shows this button only once the workflow file is also on your default branch, such as `main`. Until then, use **Re-run all jobs** on an earlier run, or push an empty commit: `git commit --allow-empty -m "Redeploy staging" && git push origin staging`.)

### Troubleshooting a failed run

The **config check** runs first. It checks that the secrets and variables the pipeline needs are set and valid, and that every step file in `.dokstage/steps/` is valid. If it passes, every other check runs even when one fails, so a red run shows all the problems at once, and nothing is deployed. Open the red stages (or read the email). Common causes are below; all of them are in the [troubleshooting guide](Docs/TROUBLESHOOTING.md):

- **The job never starts ("Waiting for a runner")** → the label is wrong. It must be a runner **label**, not its name. See Step 4.
- **The config check says `Missing ...`** → that secret or variable is not set. Run `dokstage init` again, or set it with `gh secret set` or `gh variable set`.
- **The config check names a step file** → fix that file; `dokstage steps` shows the same error on your computer.
- **The secret scan fails on old commits** → Gitleaks reads your whole git history. Rotate any key that was ever committed. Then fix the history, or allow those specific old commits (see [how to allowlist old commits in Gitleaks](Docs/PIPELINE.md#gitleaks-secret-scanning-of-the-whole-git-history)). New secrets are still caught.
- **A scanner stops the deploy** → it found something at a blocking level (Semgrep ERROR, Trivy HIGH or CRITICAL, any finding from the other scanners). Fix it, or list it in that scanner's ignore file ([what blocks a deploy and how to ignore a finding](Docs/SETUP.md#scanners-what-blocks-a-deploy)).

## Step 7: Add tests, migrations and custom steps (optional)

Tests and migrations are not in the default pipeline. Each one is a small file in `.dokstage/steps/` that the pipeline runs for you. This step covers adding, editing, moving and deleting steps, and their secrets. Run the commands in your project folder.

### Add a step

```bash
dokstage add test                                     # runs with the other checks
dokstage add migrate                                  # runs only when every check passed, before the deploy
dokstage add seed                                     # runs after the health check
dokstage add migrate-worker --after=migrate           # a second backend: right after another step
```

`add` asks where the step should run; press Enter for the places above.

### Write or edit its commands

Open `.dokstage/steps/<name>.yml`:

```yaml
name: Migrate the API database       # the label in the log and the email
phase: pre-deploy                    # set by add and move
after: checks                        # set by add and move
secrets: [STAGING_DATABASE_URL]      # the secrets this step receives
run: |                               # the commands, from the repository root
  cd api
  npm ci
  DATABASE_URL="$STAGING_DATABASE_URL" npx prisma migrate deploy
```

In a new file the `run:` section holds only comments (a hint, or a detected command to uncomment), so `dokstage steps`, `doctor` and the pipeline report `run is empty` until you write your commands. That is on purpose: an unfinished step must never look like a passing one.

### Secrets and environment variables

```bash
gh secret set STAGING_DATABASE_URL       # asks for the value. A new name adds it; an existing name changes it
gh secret list                           # names only; values cannot be read back
gh secret delete STAGING_DATABASE_URL
```

Or on GitHub: **Settings → Secrets and variables → Actions**. Use repository secrets, not environment secrets.

- A step only receives the secrets listed in its `secrets:` line, so list each new one there.
- Before deleting a secret, take it out of every `secrets:` line, or that step fails with `missing secret(s)`.
- A new value is used from the next run, with nothing to commit.
- A `migrate` file expects `STAGING_DATABASE_URL`, and the runner must be able to reach the database.
- Variables your **running app** reads are not GitHub secrets. Add, edit or remove them in Dokploy, in the application's **Environment** tab, then redeploy.

### Change where a step runs

```bash
dokstage move migrate                    # shows the list and asks
dokstage move migrate --after=checks     # no question (write it with the =)
```

| `--after=`        | The step runs                                 |
| ------------------- | --------------------------------------------- |
| `config-check`    | after the config check                        |
| `secrets-scan`    | after the secret scans                        |
| `security-scans`  | after the other scans                         |
| `lint-build`      | after lint and build                          |
| `checks`          | only if every check passed, before the deploy |
| `deploy`          | after the deploy, before the health check     |
| `health-check`    | after the health check                        |
| another step's name | right after that step                         |

The first four are checks: a step there runs even when something else failed. Keep migrations at `checks`.

### Delete or rename a step

To delete a step, delete its file (`rm .dokstage/steps/migrate-worker.yml`). If another step runs after the one you delete, first give that step a new place (`dokstage move <other>`). If the file is already gone, edit the other step's `after:` line by hand. Otherwise `steps` and the pipeline stop with `unknown position`. To rename a step, rename its file and change any `after:` that uses the old name.

### Check and push

```bash
dokstage steps                            # shows the whole pipeline with your steps in place
git add -A .dokstage                      # -A also records deleted files
git commit -m "Update pipeline steps"
git push origin staging
```

**You should see:** your steps listed by `steps`, and in the next run each has its own line in the email. If `add` or `move` says the installed pipeline is older, run `dokstage upgrade` first. More examples and the file format: [Docs/STEPS.md](Docs/STEPS.md).

## What next

- **Migrations in the app itself?** If your container already migrates when it starts, you do not need a `migrate` step.
- **Update later.** `npm install -g dokstage@latest`, then `dokstage upgrade`, read the changes, commit. Your own step files are never touched. Coming from 0.2? Read [Docs/UPGRADING.md](Docs/UPGRADING.md) first.
- **A key leaked?** Create a new key in Dokploy, save it with `gh secret set DOKPLOY_API_KEY`, then delete the old key in Dokploy. (Running `dokstage init` again also works, but it cannot read secrets back, so you type the Dokploy URL and key again.)

| Page                                              | What is in it                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [Docs/RUNNER.md](Docs/RUNNER.md)                   | Runners in depth: several repositories on one VM, organization runners, upkeep, removal, problems |
| [Docs/SETUP.md](Docs/SETUP.md)                     | Reference: every secret and variable, scanners                                                    |
| [Docs/TROUBLESHOOTING.md](Docs/TROUBLESHOOTING.md) | Something failed: symptoms and fixes                                                              |
| [Docs/PIPELINE.md](Docs/PIPELINE.md)               | What each stage does, and how the deploy wait works                                               |
| [Docs/STEPS.md](Docs/STEPS.md)                     | Tests, migrations and custom steps                                                                |
| [Docs/EMAIL.md](Docs/EMAIL.md)                     | Email reports: Resend, Gmail or any SMTP server                                                   |
| [Docs/ARCHITECTURE.md](Docs/ARCHITECTURE.md)       | How it is built, and why; the security model                                                      |
| [Docs/CODEBASE.md](Docs/CODEBASE.md)               | A map of this repository's source                                                                 |
| [Docs/DEVELOPMENT.md](Docs/DEVELOPMENT.md)         | Working on dokstage: tests, local install, releasing                                              |

---

## How it works: the staging pipeline, stage by stage

`dokstage init` is an installer. It writes a workflow and a few small scripts into your repository and stores your credentials as GitHub secrets. After that the pipeline runs entirely inside GitHub Actions; Dokstage itself is not needed to run it. The first thing every run does is a **gate**: if the pushed branch is not the one named in `STAGING_BRANCH`, the run stops there and nothing is scanned or deployed. On the staging branch, each push or merge (or a manual **Run workflow**) follows this flow:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/pipeline-flow-dark.svg">
    <img src="https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/pipeline-flow.svg" alt="Dokstage pipeline: a push or merge to the staging branch passes a gate (any other branch stops there: no scan, no deploy) and a config check, then six scanners in order (Gitleaks, TruffleHog, OSV-Scanner, Semgrep, Trivy, zizmor), then lint and build with your optional tests; only if every check passed, your optional migrations, then deploy to Dokploy, wait until done, health check, your optional post-deploy steps and an email report. Every check runs; the deploy happens only if all passed." width="100%">
  </picture>
</p>

<details>
<summary><strong>Same flow as text</strong></summary>

```
gate -> config check (if either fails, nothing else runs)
Every check runs, even if one fails:
  secret scan (Gitleaks, TruffleHog) -> dependency scan (OSV-Scanner) -> code scan (Semgrep)
  -> Docker/IaC scan (Trivy) -> workflow security (zizmor) -> your lint, typecheck and build -> your test steps
Only if every check passed:
  your migration (pre-deploy) steps -> Dokploy deploy + wait for it to finish -> health check -> your post-deploy steps
Always: email
```

</details>

Deploys are **verified**: triggering Dokploy is not the same as deploying, so Dokstage waits for the deployment it started to finish (up to `DEPLOY_TIMEOUT_MINUTES`, 15 by default), then checks your health URL. `dokstage upgrade` refreshes the generated files later and never touches the step files you wrote.

## CLI commands and flags

| Command                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dokstage init`         | Write the workflow and `.dokstage/`, save GitHub secrets and variables. Flags: `--yes` (read answers from environment variables, ask nothing), `--dry-run` (list the files and setting names, change nothing), `--force` (overwrite existing workflow and `.dokstage/` files), `--skip-github` (write files only; set no secrets or variables, and print the application ID or `DOKPLOY_APPS` value to set by hand), `--skip-runner-check` (do not check that a runner has the label) |
| `dokstage doctor`       | Check secrets, variables, Dokploy access, the runner, your step files, and that the installed files match the CLI version. Flags: `--skip-runner-check`, `--on-runner`                                                                                                                                                                                                                                                                                                                            |
| `dokstage add <name>`   | Create a step file (`test`, `e2e`, `migrate`, `seed`, `smoke`, or any name) and choose where it runs. `--after=<where>` skips the question                                                                                                                                                                                                                                                                                                                                                |
| `dokstage move <name>`  | Change where a step runs (`--after=<where>` skips the question)                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `dokstage steps`        | Show the whole pipeline with your steps in place                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `dokstage upgrade`      | Refresh the generated files; never touches your step files. If the files are newer than the CLI it refuses, unless you add `--force`                                                                                                                                                                                                                                                                                                                                                                |
| `dokstage dokploy apps` | List your Dokploy applications with their IDs (also `find <text>` and `id <project> <app> [environment]`). Needs `DOKPLOY_URL` and `DOKPLOY_API_KEY` set in your shell                                                                                                                                                                                                                                                                                                                        |
| `dokstage skill`        | Install the `dokstage` skill for your coding agents ([quick start](#quick-start-with-your-ai-coding-agent))                                                                                                                                                                                                                                                                                                                                                                                          |

`dokstage --help` lists the commands and `dokstage --version` prints the version. Unknown flags are rejected, so a typo never runs a real `init`.

## GitHub secrets and variables

Saved by `init`, except `DEPLOY_TIMEOUT_MINUTES`. You can also edit them under **Settings → Secrets and variables → Actions**.

| Name                                                                                                                                                    | Kind                  | Meaning                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DOKPLOY_URL`, `DOKPLOY_API_KEY`, `DOKPLOY_APPLICATION_ID`                                                                                        | secrets               | Dokploy access and the application to deploy ([several apps](Docs/SETUP.md#several-applications-in-one-repo): the `DOKPLOY_APPS` variable replaces the ID and `HEALTH_URL`) |
| `MAIL_FROM`, `MAIL_TO`, `RESEND_API_KEY`, `SMTP_USER`, `SMTP_PASSWORD` (secrets); `MAIL_PROVIDER`, `SMTP_HOST`, `SMTP_PORT` (variables) | secrets and variables | optional email reports: only the ones your email service needs are set (see [Email reports](#email-reports-resend-gmail-or-smtp))                                               |
| `STAGING_BRANCH`                                                                                                                                      | variable              | the branch that deploys (default `staging`)                                                                                                                                  |
| `STAGING_RUNNER`                                                                                                                                      | variable              | runner **label**; if unset: `ubuntu-latest`                                                                                                                            |
| `HEALTH_URL`                                                                                                                                          | variable              | URL checked after the deploy                                                                                                                                                   |
| `DEPLOY_TIMEOUT_MINUTES`                                                                                                                              | variable              | optional, not set by init; how long to wait for Dokploy to finish (default 15). Set it with `gh variable set DEPLOY_TIMEOUT_MINUTES --body 20`                               |

## Email reports: Resend, Gmail or SMTP

Every run can end with an HTML email. When `dokstage init` asks, choose **Resend**, **Gmail** (with a Google app password) or **any SMTP server**, or skip it. Nothing extra is installed, and a failed send never fails a deploy. Step by step for each service: [Docs/EMAIL.md](Docs/EMAIL.md).

## Security

Report problems privately through the repository's **Security** tab ([SECURITY.md](SECURITY.md)). Scanner images and actions are pinned by digest or commit SHA. Secrets never appear on command lines, and the emailed log is cleaned of known secret values. A scanner that fails to run is never reported as a clean scan. Details: [security model](Docs/ARCHITECTURE.md). If a key was ever committed, rotate it: no scanner can make a leaked key safe again.

## FAQ

<details>
<summary><strong>How do I deploy to Dokploy from GitHub Actions?</strong></summary>

Run `dokstage init` in your repository. It writes a workflow that triggers the Dokploy API after your checks pass and waits for the deployment to finish. Follow the [step-by-step setup](#step-1-install-dokstage).

</details>

<details>
<summary><strong>How do I stop Dokploy deploying before my tests pass?</strong></summary>

Turn **Auto Deploy** off for the application in Dokploy. Dokstage then deploys only when every check (scanners, lint and build, your test steps) has passed. See [What you need before you start](#what-you-need-before-you-start).

</details>

<details>
<summary><strong>How do I set up a self-hosted GitHub Actions runner for Dokploy?</strong></summary>

See [Step 4](#step-4-choose-where-it-runs) for one repository or several on one VM, and [Docs/RUNNER.md](Docs/RUNNER.md) for the full guide.

</details>

<details>
<summary><strong>Do I need Dokploy already?</strong></summary>

Yes. Dokstage triggers and checks a deployment of an application that already exists in Dokploy. It does not install Dokploy or create applications.

</details>

<details>
<summary><strong>Does it only work for Node projects?</strong></summary>

No. The deploy, scans and checks work for any language. The lint and build stage detects Node and Python projects; for anything else add your own commands as [custom steps](#step-7-add-tests-migrations-and-custom-steps-optional).

</details>

<details>
<summary><strong>Can it deploy to production?</strong></summary>

Dokstage is built for staging, and `staging` is the default branch. But it has no built-in block on other branches. It deploys the branch named in `STAGING_BRANCH` to the Dokploy application whose ID is in `DOKPLOY_APPLICATION_ID` (or to those listed in `DOKPLOY_APPS`), and it never checks that either one is "staging". If you set `STAGING_BRANCH` to `main` and point it at a production application, it will deploy production, after the same scans and checks. Pushes to any other branch are skipped.

To keep staging safe, use a branch that is only for staging, and make sure the application ID (or every app in `DOKPLOY_APPS`) is your staging application (`dokstage dokploy apps` lists them).

</details>

<details>
<summary><strong>What if my app has no health endpoint?</strong></summary>

Use any URL of your staging app that answers with a 2xx status, such as the home page. A health URL is required; with [several apps](Docs/SETUP.md#several-applications-in-one-repo) a background service can say `none`.

</details>

<details>
<summary><strong>Can I skip the email report?</strong></summary>

Yes. Leave the email question blank. To turn it off later, run `dokstage init` again and answer `none`, or set `MAIL_PROVIDER` to `none` yourself (`gh variable set MAIL_PROVIDER --body none`). You can also delete the secrets: `gh secret delete RESEND_API_KEY` (and the other email secrets listed under [Uninstall](#uninstall)). Running `init` again with a blank answer does not remove them.

</details>

<details>
<summary><strong>Where are my secrets stored?</strong></summary>

In GitHub secrets, set through `gh`. Dokstage never writes them to a file in your repository.

</details>

<details>
<summary><strong>How do I remove Dokstage?</strong></summary>

See [Uninstall](#uninstall).

</details>

<details>
<summary><strong>Can I use a self-hosted runner on a public repository?</strong></summary>

Not safely. A pull request from a stranger could run code on your machine. Use self-hosted runners for private repositories.

</details>

## Uninstall

Removing Dokstage has two parts. They are separate, so do the one you need.

**1. Remove the command from your computer.** Use the line that matches how you installed it:

```bash
npm uninstall -g dokstage     # installed with: npm install -g dokstage
npm uninstall dokstage        # installed in a project with: npm install --save-dev dokstage
npm unlink -g dokstage        # installed from source with: npm link
```

**2. Remove the pipeline from a repository.** Run this in the project's root folder. It deletes the workflow and the `.dokstage/` folder, then the secrets and variables `init` saved. The pipeline stops running once the commit that deletes the workflow is on your staging branch. (A branch that still contains the workflow file keeps running it, so remove it from every branch that has it.) A "not found" message for a name you never set (for example the email secrets) is fine.

```bash
git rm -r .github/workflows/dokstage-staging.yml .dokstage
git commit -m "Remove Dokstage"
git push

gh secret delete DOKPLOY_URL
gh secret delete DOKPLOY_API_KEY
gh secret delete DOKPLOY_APPLICATION_ID
gh secret delete MAIL_FROM
gh secret delete MAIL_TO
gh secret delete SMTP_USER
gh secret delete SMTP_PASSWORD
gh secret delete RESEND_API_KEY
gh secret delete RESEND_TO_EMAILS; gh secret delete RESEND_FROM_EMAIL   # names used by older versions

gh variable delete STAGING_BRANCH
gh variable delete STAGING_RUNNER
gh variable delete HEALTH_URL; gh variable delete DOKPLOY_APPS
gh variable delete MAIL_PROVIDER
gh variable delete SMTP_HOST
gh variable delete SMTP_PORT
gh variable delete DEPLOY_TIMEOUT_MINUTES
```

If you also set up your own runner for it, remove that too: [Remove a runner](Docs/RUNNER.md#remove-a-runner). Removing Dokstage does not touch your application or anything in Dokploy.

## Third-party tools: Gitleaks, TruffleHog, OSV-Scanner, Semgrep, Trivy, zizmor

Dokstage runs these as **separate, pinned container images**. It does not bundle or redistribute them. Each has its own license.

| Tool                                                       | Used for                            | License                                                                                   |
| ---------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------- |
| [Gitleaks](https://github.com/gitleaks/gitleaks)            | secrets in git history              | MIT                                                                                       |
| [TruffleHog](https://github.com/trufflesecurity/trufflehog) | verified live secrets               | AGPL-3.0                                                                                  |
| [OSV-Scanner](https://github.com/google/osv-scanner)        | vulnerable dependencies             | Apache-2.0                                                                                |
| [Semgrep](https://github.com/semgrep/semgrep)               | code scanning                       | LGPL-2.1 (Community Edition engine; the registry rules it downloads have their own terms) |
| [Trivy](https://github.com/aquasecurity/trivy)              | Dockerfile and infrastructure files | Apache-2.0                                                                                |
| [zizmor](https://github.com/zizmorcore/zizmor)              | GitHub Actions workflow security    | MIT                                                                                       |

Dokstage is an independent project. It is not affiliated with or endorsed by Dokploy or GitHub. Dokploy, GitHub and the other names above belong to their owners.

## Contributing

Welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Bugs and ideas go in [issues](https://github.com/NetPyTech/dokstage/issues).

## License

[MIT](LICENSE) © 2026 [NetPy Technologies](https://netpy.in)
