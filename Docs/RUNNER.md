# Self-hosted GitHub Actions runner for Dokploy staging: setup guide

This guide shows how to run the Dokstage pipeline on GitHub's machines or on your own VM, including how to serve several repositories from one VM. Read it if your staging server or database is on a private network, or if you want faster builds on your own machine.

A **runner** is the machine that executes your pipeline. Dokstage works with either kind:

- **GitHub-hosted:** GitHub lends you a fresh virtual machine for every run. Nothing to set up.
- **Self-hosted:** a machine you run (a VM, a server). You install GitHub's runner program on it once; GitHub then sends jobs to it.

This guide covers choosing, setting up one runner, **running several repositories on one VM**, sharing a runner across an organization, keeping runners healthy, removing them and fixing problems. The runner and the pipeline's scripts assume a Linux machine with bash. Commands are for Ubuntu or Debian; other Linux distributions differ only in how you install packages.

The short version of this guide is in [Step 4 of the README](../README.md#step-4-choose-where-it-runs); this page goes deeper.

## Choose a runner: GitHub-hosted or self-hosted

| | GitHub-hosted | Self-hosted |
|---|---|---|
| Setup | none | an hour, once per VM |
| Clean machine every run | yes | no (files and Docker images stay) |
| Can reach your private network or database | no | yes |
| Speed | Docker builds start cold | image and layer cache stays warm |
| Cost | uses your plan's free minutes on private repos | your own machine |
| Safe for pull requests from strangers | yes | **no** |

Use **GitHub-hosted** if your Dokploy URL and health URL are reachable from the internet and you do not need a private database during the pipeline (for example for migrations). Use **self-hosted** if staging lives on a private network, or you want warm caches.

If you pick GitHub-hosted, you are done: the label is `ubuntu-latest` (the default), and you can skip the rest of this guide.

## Set up a runner for one repository

You will install the runner on a VM, connect it to one repository, run it as a background service, and give Dokstage its **label**.

**You need:** a Linux VM (Ubuntu 22.04 or 24.04 is a good choice) with internet access, `sudo`, and admin access to the GitHub repository. You do **not** need to install Node.js on it: the pipeline installs the Node version it needs itself.

### 1. Prepare the VM

```bash
sudo apt-get update
sudo apt-get install -y curl git docker.io
# Python projects only: the lint stage builds a virtual environment, which needs python3-venv
sudo apt-get install -y python3 python3-venv
```

(`docker.io` is Ubuntu's Docker package. For the newest Docker follow Docker's own install guide for your distribution.) Create a dedicated user that will run the jobs, and let it use Docker:

```bash
sudo useradd -m -s /bin/bash github-runner
sudo usermod -aG docker github-runner
```

> The `docker` group is effectively root on that machine: anyone who can run a Docker command can read any file on it. Use a VM that only holds this runner, and use it for **private repositories only**.

**You should see:** `sudo -u github-runner docker run --rm hello-world` prints "Hello from Docker!". If it says "permission denied", log out and in again, or run `sudo systemctl restart docker`.

### 2. Make a folder for this repository's runner

Use **one folder per runner**. A good habit is one folder per repository under `/opt/runners/` (not inside the runner user's home folder: on recent Ubuntu other users cannot enter it, and you will need to run `svc.sh` as your admin user later):

```bash
sudo mkdir -p /opt/runners/my-app
sudo chown -R github-runner:github-runner /opt/runners
sudo -iu github-runner          # switch to the runner user
cd /opt/runners/my-app
```

### 3. Download the runner program

In GitHub open your repository, then **Settings → Actions → Runners → New self-hosted runner**, choose **Linux**, then the architecture that matches your VM (run `uname -m`: **x64** for `x86_64`, **ARM64** for `aarch64`). That page shows the current download and `config` commands and a registration token. Copy the **Download** commands from it and run them inside your folder (they download a `.tar.gz` and unpack it). **Skip the first line**, `mkdir actions-runner && cd actions-runner` (the "Create a folder" step): you are already in your folder, and running it would put the runner one level deeper, where the later steps will not find it. Keep the optional "validate the hash" step. Do not copy version numbers from this guide: the runner program changes often and the page always has the current one.

**You should see:** the folder now contains `config.sh`, `run.sh`, `svc.sh` and a `bin` folder.

### 4. Register the runner with the repository

Still on that GitHub page, look under **Configure**. GitHub shows a ready-made `config.sh` line with your repository URL and a fresh token already filled in. Copy it. The token is **short-lived** (it expires after about an hour), so use it right away. Then add three flags to the end of that line:

```bash
# GitHub shows this (copy it from the page; do not type the token by hand):
./config.sh --url https://github.com/<owner>/<repo> --token <TOKEN>

# Run it with the three flags added at the end:
./config.sh --url https://github.com/<owner>/<repo> --token <TOKEN> --unattended --name my-app-runner --labels staging
```

- `--name` must be a **unique name** among that repository's runners.
- `--labels staging` adds your own label. The runner also gets the automatic labels `self-hosted`, `Linux` and `X64` (`ARM64` on an ARM VM).
- `--unattended` stops `config.sh` from asking questions: it uses the defaults (work folder `_work`) for anything you did not pass. Leave it out if you would rather be asked.

**You should see:** `Runner successfully added` and `Settings saved`.

### 5. Test it once by hand

```bash
./run.sh
```

**You should see:** `Listening for Jobs`. In GitHub, **Settings → Actions → Runners** now lists your runner as **Idle**. Press Ctrl+C to stop it.

### 6. Install it as a service so it survives reboots

```bash
exit                                   # leave the github-runner shell, back to your sudo user
cd /opt/runners/my-app
sudo ./svc.sh install github-runner
sudo ./svc.sh start
sudo ./svc.sh status
```

**You should see:** `Active: active (running)` and, on GitHub, the runner **Idle**. The service is called `actions.runner.<owner>-<repo>.<runner name>.service` (GitHub shortens it if it is very long; the exact name is in the `.service` file in the runner folder).

### 7. Tell Dokstage the label

#### Runner name or label?

Every runner has both, and Dokstage only ever wants the **label**, not the runner name:

| | Name | Label |
|---|---|---|
| What it is | the runner's own title | a tag on the runner; jobs ask for a tag |
| Set by | `--name my-app-runner` | `--labels staging`, plus the automatic `self-hosted`, `Linux`, `X64` |
| Where you see it | the list under **Settings → Actions → Runners** | click the runner in that list |
| Type it at `Runner LABEL`? | **No** | **Yes**: `staging` |

`self-hosted` is a label too and works, but it matches any self-hosted runner the repository can reach, so your own label is safer.

Jobs ask for a label; a name never matches. During `dokstage init`, answer the runner question with `staging`, or set it later:

```bash
gh variable set STAGING_RUNNER --body staging
```

Run it **on your own computer, inside your project folder**, not in the runner folder: that folder is not a git repository, so `gh` could not tell which repository you mean. (From anywhere else, add `--repo <owner>/<repo>`.)

`dokstage init` checks the label against your repository's runners (and your organization's) and refuses one that matches none, so a wrong value is caught early. If you set it up before the runner exists, see [the troubleshooting table](#troubleshooting-self-hosted-runners).

## Run several repositories on one VM

One VM can serve many repositories, but **a runner belongs to exactly one repository**. So the rule is:

> **One folder per runner, one runner per repository.** For three repositories on one VM you set up three runners, each in its own folder, each registered to its own repository, each running as its own service.

Example layout on a VM that serves three repositories (all under `/opt/runners/`):

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/runner-flow-dark.svg">
    <img src="https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/runner-flow.svg" alt="Several repositories on one Linux VM: each repository (for example acme/api, acme/web, acme/worker) has its own runner in its own folder under /opt/runners and its own service. The runners share the VM's CPU, memory, disk and Docker, and share one trust boundary because they run as the same Unix user. Each runner runs one job at a time." width="100%">
  </picture>
</p>

The same layout as text, with each runner's service name:

```
/opt/runners/
├── api/       registered to  acme/api     name: vm1-api      service: actions.runner.acme-api.vm1-api
├── web/       registered to  acme/web     name: vm1-web      service: actions.runner.acme-web.vm1-web
└── worker/    registered to  acme/worker  name: vm1-worker   service: actions.runner.acme-worker.vm1-worker
```

Repeat the single-repository steps above **for each repository**, with these rules:

1. **Unpack a fresh runner program into each folder.** Never copy a runner folder that is already configured: it contains that runner's registration and credentials, and two copies would fight over one identity.
2. **Get a fresh token for each repository.** Open each repository's own **Settings → Actions → Runners → New self-hosted runner** page. A token only works for the repository it came from and is short-lived.
3. **Give each runner a unique name** (include the VM and repository, as in the example) and pass that repository's URL to `config.sh`.
4. **Install each one as its own service** by running `sudo ./svc.sh install github-runner` from inside that runner's folder. Run every `svc.sh` and `run.sh` command from inside the folder of the runner you mean.
5. **Use the same label everywhere if you like.** A runner only receives jobs from its own repository, so `staging` can be the label in all three, and each repository sets `STAGING_RUNNER=staging` for itself.

What this means in practice:

- **Parallel jobs.** Each runner runs **one job at a time**. Three runners can run three jobs in parallel, one per repository. Two pushes to the same repository wait for each other on that repository's single runner (if more arrive while one runs, GitHub keeps only the newest waiting).
- **Shared on the VM:** CPU, RAM, disk, and the Docker daemon. The scanner images are pulled once and reused by every repository, which saves time and bandwidth.
- **Separate folders, not separate security:** each runner has its own `_work` directory, so jobs do not mix files by accident. That is **not** isolation. All the runners run as the **same Unix user** (and that user is in the `docker` group), so they share one trust boundary: a job in one repository can read another runner's folder, including its checkout and its registration credentials, and the secrets of jobs running at the same time.
- **Sizing (a guideline, not a measurement).** The scanners and builds are the heavy part. If all repositories may push at once, plan for roughly 2 vCPU and 4 GB of RAM per runner, and enough disk for the Docker images plus each repository's `_work` folder. Start small and add runners or memory when jobs queue or run out of space.
- **Trust.** Put only repositories whose writers you trust equally on one VM, and use **one VM per trust boundary** for the rest. Extra Unix users and `chmod 700` on each runner folder guard against accidents, but anyone who can use Docker can still reach everything on the machine, so they are not a substitute for separate VMs.

**You should see**, with all three set up: `systemctl list-units 'actions.runner.*'` lists three active services, and each repository's **Settings → Actions → Runners** page shows its own runner as Idle.

## Share one runner across an organization

If your repositories live in one GitHub **organization**, there is a simpler layout: a single **organization-level runner** that all (or selected) repositories can use, instead of one runner per repository.

1. An organization owner opens **Organization → Settings → Actions → Runners → New runner** (GitHub shows the same download and `config.sh` commands, but with a URL like `https://github.com/<org>`).
2. Set it up in one folder exactly as above, using the organization URL.
3. Decide which repositories may use it with a **runner group** (Organization → Settings → Actions → Runner groups). Choose **selected repositories**, not all repositories, and list only repositories whose writers you trust equally: they share one trust boundary. Custom groups need a GitHub Team or Enterprise plan; the default group is available on every plan.
4. Give the runner a **custom label** (for example `acme-staging`) and set `STAGING_RUNNER` to it in each repository, or once as an organization variable (`init --yes` keeps an org-level value when you do not set `STAGING_RUNNER`, instead of writing the default over it; in an interactive `init`, the prompt offers the org's value and the label you confirm is saved on the repository). Do not rely on the automatic `self-hosted` label: it matches any self-hosted runner a repository can reach. `dokstage init` and `dokstage doctor` look at both the repository's runners and the organization's.

Trade-off: one folder to maintain instead of many, but repositories compete for the same runner, so jobs from different repositories queue. Add a second org-level runner on the same VM (another folder) for more parallelism. Personal accounts have no organization, so use the one-runner-per-repository layout above.

## Keep runners healthy: status, logs, restarts and disk space

| Task | How |
|---|---|
| Is it running? | `sudo ./svc.sh status` (from the runner folder), or `systemctl list-units 'actions.runner.*'` |
| Read its logs | `journalctl -u actions.runner.<owner>-<repo>.<name>.service -f` |
| Restart | `sudo ./svc.sh stop && sudo ./svc.sh start` |
| Updates | the runner program updates itself; a runner that was offline for a long time may need to be removed and re-registered |
| Disk space | check `df -h`; clear old images with `docker image prune` (and `docker system prune` only if you accept losing every unused image and cache); old workspaces live in each runner's `_work` folder |
| Check Dokstage's view | run `sudo -iu github-runner docker info` on the VM to verify the runner user can use Docker (`dokstage doctor --on-runner` also checks Docker, but it needs `gh` logged in and a clone of your repository on that VM), and `dokstage doctor` anywhere to verify the runner is online |

## Remove a runner

In **Settings → Actions → Runners**, click the runner and choose **Remove**. GitHub shows the `./config.sh remove --token ...` command with a removal token; copy it. Then, from the runner's own folder:

```bash
sudo ./svc.sh stop
sudo ./svc.sh uninstall
./config.sh remove --token <TOKEN>     # the token from the runner's Remove page
cd .. && rm -rf my-app
```

If the VM is already gone, open **Settings → Actions → Runners**, click the runner and choose **Remove**.

## Troubleshooting self-hosted runners

| Symptom | Cause and fix |
|---|---|
| The job stays on "Waiting for a runner to pick up this job" | No online runner has the label in `STAGING_RUNNER`. A runner **name** is not a label. List labels with `gh api repos/<owner>/<repo>/actions/runners --jq '.runners[] \| {name, status, labels: [.labels[].name]}'` and fix the variable, or add the label to the runner. |
| The runner shows **Offline**, or `dokstage doctor` says `<name> is offline` | Its service is stopped or the VM cannot reach GitHub: `sudo ./svc.sh status` and `journalctl -u <service>`. |
| `Http response code: NotFound` or "token" errors from `config.sh` | The registration token expired (about an hour) or belongs to a different repository. Copy a new one from the right repository's page. |
| `A runner exists with the same name` | Names must be unique within a repository. Pick another `--name`, or add `--replace` to take over a runner you deleted. |
| `permission denied ... docker.sock` in a scanner stage | The service user is not in the `docker` group, or the group change did not apply: `sudo usermod -aG docker github-runner`, then `sudo ./svc.sh stop && sudo ./svc.sh start`. |
| Two runners behave strangely or one keeps going offline | They share one folder or one copied configuration. Give every runner its own folder with a fresh package and registration. |
| `init` says `Runner label "..." matches no runner` | No runner that the repository (or its organization) has registered carries that label. `init` prints the labels it found. Common causes: you typed the runner's **name** (`init` then adds `"..." is the NAME of a runner`; see [Runner name or label?](#runner-name-or-label)); a typo in the label; the runner was registered without `--labels`; the runner is not registered yet, or is registered to another repository. Fix the label, add it to the runner with the `gh api` command `init` prints, or register the runner first. To save the label before the runner exists, run `dokstage init --skip-runner-check`. |
| `init` or `doctor` refuses a label for a larger GitHub-hosted runner | Dokstage only recognises the standard GitHub-hosted labels (`ubuntu-latest`, `ubuntu-24.04` and so on). Use `--skip-runner-check` with both commands. |
| `init` warns `could not verify the runner label` | `gh` could not list the repository's runners (it needs admin access). `init` carries on; check by hand that the runner has that label |
| `init` warns `no runner I can list has the label`, or `dokstage doctor` says the label could not be verified | Organization-level runners are only visible to organization admins. Check the label by hand on the runner page. |

## Security notes for self-hosted runners

- Use self-hosted runners for **private repositories only**. On a public repository, a pull request from a fork can run its own untrusted code on your machine.
- Dokstage's workflow runs only on `push` (and manual dispatch), never on pull requests, so pull-request code from forks is never executed by it. Do not add other workflows that run fork pull-request code on the same runner.
- The runner user belongs to the `docker` group, which is root-equivalent. Keep the VM dedicated to this job.
- The runner's `.credentials` files are secrets. Do not copy, share or back up a runner folder to somewhere others can read.
