# Upgrading Dokstage to a new version: steps and breaking changes

This page shows how to move a repository to a newer Dokstage version, and what changed between versions. Follow it in each repository that uses Dokstage, whenever you update the `dokstage` CLI.

## Before you upgrade

- `dokstage --version` shows the CLI version installed on your computer.
- `.dokstage/VERSION` in the repository shows the version its pipeline files came from.
- `dokstage doctor` compares the two. A `FAIL installed files match this CLI` line means they differ.
- `dokstage init` stops while they differ (`The files here come from dokstage X, but this CLI is Y`). Run `dokstage upgrade` first; if the files are newer than the CLI, update the CLI instead.

`dokstage upgrade` needs no GitHub login and no Dokploy access: it only rewrites files in your repository.

## Upgrade a repository step by step

1. Update the CLI:

   ```bash
   npm install -g dokstage@latest
   ```

   (Without a global install, run every command below as `npx dokstage@latest <command>`.)

   If you installed the dokstage skill for your coding agent, run `dokstage skill` again so it describes the new version.

2. From the **repository root**, refresh the generated files. This rewrites the workflow (`.github/workflows/dokstage-staging.yml`) and the scripts in `.dokstage/`. Your step files in `.dokstage/steps/` are never touched.

   ```bash
   dokstage upgrade
   ```

3. Read what changed:

   ```bash
   git diff
   ```

4. Check your step files against the new version. `dokstage steps` reports any step file the new version rejects; `dokstage doctor` checks everything else.

   ```bash
   dokstage steps
   dokstage doctor
   ```

   If `upgrade` printed `note: these steps are checks, so they now run even when another check fails`, run `dokstage move <name> --after=checks` before you push for each listed step that changes a database or a deployment (see [the 0.2 to 0.3 changes](#upgrade-from-02-to-03-what-changed)).

5. Commit and push:

   ```bash
   git add .github .dokstage && git commit -m "Upgrade Dokstage" && git push
   ```

**You should see:** `dokstage upgrade` prints `updated <file>` for each file and ends with `review the diff and commit it`. The next push to your staging branch runs the new pipeline.

## What `dokstage upgrade` refuses or reports

| Message | What it means and what to do |
|---|---|
| `Run dokstage from the repository root (...)` | You are in a subfolder. `cd` to the folder the message names and run it again |
| `dokstage is not installed here (no .dokstage/VERSION). Run: dokstage init` | This repository has no Dokstage pipeline yet. Run `dokstage init` instead |
| `The files here come from dokstage X, but this CLI is Y` | The repository is newer than your CLI (a teammate upgraded first). Update the CLI with `npm install -g dokstage@latest`. `dokstage upgrade --force` downgrades the files anyway |
| `note: dokstage no longer uses .dokstage/<file>` | This version no longer ships that file. `upgrade` does not delete it: remove it with `git rm` unless you added it yourself |
| `note: these steps are checks, so they now run even when another check fails` | See the `test` step row in [the 0.2 to 0.3 changes](#upgrade-from-02-to-03-what-changed) |

## Upgrade from 0.3.0 to 0.3.1: what changed

| What changed | What you do |
|---|---|
| The `gate` job now runs on the `STAGING_RUNNER` runner too, not always on `ubuntu-latest`. With a self-hosted runner, no job uses GitHub-hosted (billed) minutes, and a run no longer stops when those minutes are used up | Run `dokstage upgrade`, commit and push. A push to any branch now waits while your runner is busy or offline |

## Upgrade from 0.2 to 0.3: what changed

| What changed | What you do |
|---|---|
| Warn mode is gone: `SCAN_MODE` no longer exists, and every finding blocks the deploy | Expect the first run to report findings. Fix them or [record them in ignore files](SETUP.md#scanners-what-blocks-a-deploy). Remove the old variable with `gh variable delete SCAN_MODE` |
| Every check runs even after one fails; nothing is migrated or deployed unless all passed | Nothing |
| `required: false` is rejected | Delete that line from your step files |
| Steps can be placed with `after:`, `dokstage add` and `dokstage move` | Run `dokstage upgrade` first: until then `add` and `move` stop with `The installed pipeline is older and cannot place steps`. Read the next row before you push |
| A `test` step now runs even when another check fails. 0.2 saved every custom name this way, including ones such as `db-push` or `deploy-worker` | `dokstage upgrade` lists these steps. Move each one that changes something: `dokstage move <name> --after=checks`. Names containing migrate or seed also stop the run until you do this (or add `after: lint-build` to keep it among the checks) |
| The email lists every stage and step | Nothing |
| Trivy now reads a `.trivyignore` in the repository root | Nothing |
| Running steps by hand uses `--after=<position>`, not `--phase=` | Update any script of your own |

## Upgrade from one Dokploy application to several

Run `dokstage upgrade` **before** `dokstage init`: an older pipeline cannot deploy a list of applications, and `init` refuses to save one until the files are upgraded. The full steps are in [Changing the list](SETUP.md#changing-the-list).
