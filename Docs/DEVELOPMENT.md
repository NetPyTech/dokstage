# Developing Dokstage: setup, tests and releasing to npm

This page is for people who change Dokstage itself. It follows the order you work in: set up a local copy, run the tests, make a change, check the generated workflow, open a pull request, and release a new version to npm. To learn how the pieces fit first, read [the architecture overview](ARCHITECTURE.md) and [the codebase map](CODEBASE.md).

## Set up a local development environment

You need Node 18 or newer and git. There is no install step, because Dokstage has no dependencies.

```bash
git clone https://github.com/NetPyTech/dokstage.git
cd dokstage
npm test                       # no install step: there are no dependencies
node bin/dokstage.js --help    # run the CLI from source
```

You do not need Docker, `gh` or a Dokploy instance to run the tests; the tests replace all three with fakes. A few tests drive the real Gitleaks binary. They are skipped unless `GITLEAKS_BIN` points at one (or `gitleaks` is on your `PATH`). CI installs a pinned, checksum-verified copy, so they always run there.

### Try your changes in another repository

Link the clone globally, so the `dokstage` command runs your working copy:

```bash
npm link                       # `dokstage` now runs this folder; edits apply immediately
cd ~/projects/some-app && dokstage init --dry-run
npm unlink -g dokstage         # when done
```

If `npm link` (or `npm install -g`) fails with `EACCES`, npm's global folder is owned by root. Do not use `sudo`. Instead, give npm a folder you own and put it on your `PATH`:

```bash
mkdir -p ~/.npm-global && npm config set prefix ~/.npm-global
export PATH="$HOME/.npm-global/bin:$PATH"     # also add this line to ~/.bashrc, ~/.zshrc or your fish config
```

On Windows, run the install from a terminal opened as your normal user; the default npm prefix there is already per user.

To test the exact contents that would be published, run `npm pack` and install the tarball into a scratch project.

## Run the tests

```bash
npm test                              # everything
node --test test/dokploy.test.js      # one file
node --test --test-name-pattern='timeout'        # by name (searches every test file)
GITLEAKS_BIN=/path/to/gitleaks npm test           # include the live Gitleaks tests
```

Work test-first: write the failing test, watch it fail for the right reason, make it pass, then run the whole suite. These conventions keep the tests honest:

- Inject collaborators through `ctx.deps` or function options (`fetchImpl`, `sleep`, `spawn`, `exec`); do not mock modules. See [code conventions in CODEBASE.md](CODEBASE.md#code-conventions-commands-io-and-dependency-injection).
- Use `makeRepo()` from `test/helpers.js` for filesystem fixtures.
- You never need fake clocks: pass `sleep: async () => {}` and small timeouts.
- A "hangs forever" fake should really hang unless the code passes an `AbortSignal`. Race it against a short timer, so the test cannot pass for the wrong reason.

Some tests enforce repository rules rather than behaviour:

- `test/workflow.test.js`: pinned actions and images, no `${{ }}` inside `run:` bodies, no `pull_request_target`, every stage name present.
- `test/package.test.js`: package metadata, every doc link resolving, the pre-publish guard.
- `test/docs-structure.test.js`: doc titles and required sections, every file named in [the codebase map](CODEBASE.md), and the agent skill's commands, flags and safety rules.

## Code style

Plain modern JavaScript, ES modules, two-space indent, single quotes, no dependencies. Comment only the reason for something that is not obvious. Keep error messages actionable: say what is wrong and how to fix it, on one line where possible.

## Make a change: common tasks

Whatever you change, also:

- name every new file under `bin/`, `src/`, `templates/`, `scripts/` or `test/` in [CODEBASE.md](CODEBASE.md) (a test fails otherwise);
- update [the agent skill](../skills/dokstage/SKILL.md) if a command, flag or position it mentions changes (a test checks that each one still exists);
- update the README and the page in `Docs/` that describes the behaviour.

**Add a command**
1. Create `src/commands/<name>.js` exporting `default async function (ctx)` that returns an exit code.
2. Register it in `src/commands/index.js`. In `src/cli.js`, add it to the usage text, to `FLAGS` (its allowed flags, `[]` for none) and to the table in `checkArity` (its most positional arguments, `0` for none). A command missing from `checkArity` accepts any number of arguments.
3. Test it by calling the function with a fake `ctx`. Add it to the README command table and to [SETUP.md](SETUP.md) if users need it.

**Add a step template** (for example `lint`)
1. Copy `templates/steps/generic.yml` to `templates/steps/<name>.yml` and set its `name:`. Keep the `phase:` line (`add` replaces it with the chosen phase and `after:`) and the indented `{{HINT}}` line under `run: |`.
2. Add the name to `PHASE_BY_NAME` in `src/lib/steps.js` if it should not default to `test`, and a hint in `hintFor` if you can detect something useful.
3. Document it in [STEPS.md](STEPS.md).

**Add or change a pipeline stage**
1. Edit `templates/workflow/dokstage-staging.yml`. Pass values through `env:`, never `${{ }}` inside `run:`. Run the command through `stage.mjs` so failures are recorded, and call the Dokstage scripts from the copy the job makes, `"$RUNNER_TEMP/dokstage-runtime/<script>"`, not from `.dokstage/` (copy an existing step); add `--scan` for scanners. With `--scan`, give the scanner's findings exit code(s) with `--findings-exit=<codes>` (default 1) and any "nothing to scan" code with `--ok-exit=<codes>`; every other non-zero code is reported as a tool failure. Use `--hide=<regex>` to drop lines that print raw secrets (see `USAGE` in `stage.mjs`). A check needs the condition `if: ${{ !cancelled() && steps.config.outcome == 'success' }}` (copy it from an existing check) and must sit before "Steps after all checks". Add the stage name to `BUILTIN` in `templates/runtime/steps.mjs`, which lists the stages in order.
2. Put any new action, image or tool version in `templates/versions.json` and use an `{{action:}}`, `{{image:}}` or `{{tool:}}` placeholder.
3. Add the stage name to `test/workflow.test.js` and describe it in [PIPELINE.md](PIPELINE.md).

**Add a position for steps**: add it to `POSITIONS` (and `BUILTIN`) in `templates/runtime/steps.mjs`, add its `run-steps.mjs --after=<id>` step to the workflow in the same order, and add the row to [where a step runs in STEPS.md](STEPS.md#where-a-step-runs). `test/run-all.test.js` checks that the two lists match.

**Add a runtime script**: put it in `templates/runtime/`. It is copied into target repos automatically (`buildBundle` lists the directory), so it may import only sibling runtime files and Node built-ins. Export its logic as functions, and run only when executed directly.

**Update pinned versions**: see [updating pinned versions in PIPELINE.md](PIPELINE.md#updating-pinned-versions).

## Validate the generated workflow with actionlint and zizmor

A YAML parser is not enough. GitHub rejects files that are valid YAML but invalid workflows (a bad `uses:` reference, for instance), and the run fails in 0 seconds with "workflow file issue". After changing the workflow template or the renderer, render the file and lint it with [actionlint](https://github.com/rhysd/actionlint) and [zizmor](https://github.com/zizmorcore/zizmor), a security linter for GitHub Actions:

```bash
node -e "import('./src/lib/templates.js').then(({buildBundle})=>{const f=buildBundle().find(x=>x.dest.endsWith('dokstage-staging.yml'));require('fs').writeFileSync('/tmp/dokstage-staging.yml',f.content)})"
actionlint /tmp/dokstage-staging.yml
zizmor /tmp/dokstage-staging.yml
```

The `toJSON(secrets)` lines carry a `# zizmor: ignore[overprovisioned-secrets]` comment on purpose; [the security model](ARCHITECTURE.md#security-model-secrets-pinning-and-trust) explains why.

`test/init.test.js` also asserts that every rendered `uses:` is `owner/name@<40-hex sha>`.

## Open a pull request

Push a branch and open a pull request against `main`; [CONTRIBUTING.md](../CONTRIBUTING.md) has the checklist. Continuous integration (CI) then runs: `.github/workflows/ci.yml` runs `npm test` on Node 18, 20 and 22 for every pull request and every push to `main`, with the live Gitleaks tests switched on. Like the pipeline Dokstage installs, it pins actions to commit SHAs.

## Release a new version to npm

Dokstage is published as the public, unscoped package `dokstage` under the MIT licence.

**The guard.** `npm publish` runs the `prepublishOnly` script: the tests, then `scripts/check-pack.mjs`. That script fails if the tarball would contain repo-only paths such as `docs/`, `test/`, `.github/` or `scripts/`. npm matches the `files` list case-insensitively, so a stray lowercase `docs/` folder on your machine would be packed together with `Docs/`. Releases from CI use a clean checkout and are not affected.

**Every release (automatic).**
1. Bump `version` in `package.json` (semver; a change to generated pipeline files that users must re-apply is at least a minor bump). If users must do something when they upgrade, add a section to [UPGRADING.md](UPGRADING.md).
2. Merge to `main`.
3. Create a GitHub release with the tag `v<version>`. `.github/workflows/release.yml` checks that the release commit is on `main` and that the tag matches `package.json`, runs the tests, and runs `npm publish --provenance --access public`. Provenance is a signed link from the published package to the exact workflow run that built it; it needs the public repository and the job's `id-token: write` permission.

The publish job runs in a GitHub **environment** called `npm`. Create it under Settings → Environments, add **required reviewers** (so a release needs a second person's approval), restrict it to the `v*` tags, and store `NPM_TOKEN` (an npm automation token) there instead of as a repository secret. The workflow also refuses to publish unless the release commit is on `main`, so a release cannot point at an unreviewed branch.

zizmor reports an informational note that npm's token-less **trusted publishing** is preferred. The package already exists on npm, so you can configure it on npmjs.com (package settings, trusted publisher: this repository and `release.yml`) and then drop the secret.

After a release, users update their repositories with `npx dokstage@latest upgrade`, review the diff and commit it.

**First publish (manual, already done).** The package is on npm, so this is only needed for a new package name. Check that the name is free (`npm view <name>` should say "404 Not Found"), then:

```bash
npm login
npm test
npm pack --dry-run        # read the list: bin, src, templates, skills, Docs/*.md, LICENSE, README.md, package.json
npm publish --access public
```

## Local design records

The original design document and implementation plan live in `docs/superpowers/` (note the lowercase `docs`). That folder is git-ignored and stays on your machine. `Docs/` (capital D) is the documentation that ships.
