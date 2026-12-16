# Developing Dokstage: setup, tests and releasing to npm

For people changing Dokstage itself. This page covers local install, running the tests, common changes, validating the generated workflow and publishing a release. Read [ARCHITECTURE.md](ARCHITECTURE.md) and [CODEBASE.md](CODEBASE.md) first.

## Setup

```bash
git clone https://github.com/NetPyTech/dokstage.git
cd dokstage
npm test                       # no install step: there are no dependencies
node bin/dokstage.js --help    # run the CLI from source
```

To try your changes in another repository, link the clone globally:

```bash
npm link                       # `dokstage` now runs this folder; edits apply immediately
cd ~/projects/some-app && dokstage init --dry-run
npm unlink -g dokstage         # when done
```

If `npm link` (or `npm install -g`) fails with `EACCES`, npm's global folder is owned by root. Do not use `sudo`; give npm a folder you own and put it on your `PATH`:

```bash
mkdir -p ~/.npm-global && npm config set prefix ~/.npm-global
export PATH="$HOME/.npm-global/bin:$PATH"     # also add this line to ~/.bashrc, ~/.zshrc or your fish config
```

On Windows, run the install from a terminal opened as your normal user; the default npm prefix there is already per user. To test the exact published contents, use `npm pack` and install the tarball into a scratch project.

Requires Node 18 or newer. You do not need Docker, `gh` or a Dokploy instance to run the tests; all three are replaced by fakes. A few tests drive the real Gitleaks binary and are skipped unless `GITLEAKS_BIN` points at one (or `gitleaks` is on `PATH`); CI installs a pinned, checksum-verified copy so they run there.

## Testing

```bash
npm test                              # everything
node --test test/dokploy.test.js      # one file
node --test --test-name-pattern='timeout' test/   # by name
```

Work test-first: write the failing test, watch it fail for the right reason, make it pass, then run the whole suite. Conventions that keep tests honest:

- Inject collaborators through `ctx.deps` or function options (`fetchImpl`, `sleep`, `spawn`, `exec`); do not mock modules.
- Use `makeRepo()` from `test/helpers.js` for filesystem fixtures.
- Fake clocks are never needed: pass `sleep: async () => {}` and small timeouts.
- A "hangs forever" fake should hang for real unless the code passes an `AbortSignal`, and the test should race it against a short timer, so the test cannot pass for the wrong reason.

`test/workflow.test.js` and `test/package.test.js` enforce repository rules: pinned actions and images, no `${{ }}` inside `run:` bodies, no `pull_request_target`, every doc link resolving, package metadata.

## Common changes

**Add a command**
1. Create `src/commands/<name>.js` exporting `default async function (ctx)` that returns an exit code.
2. Register it in `src/commands/index.js`, add it to the usage text and to `FLAGS` (its allowed flags, `[]` for none) in `src/cli.js`, and to `checkArity` if it takes positional arguments.
3. Test it by calling the function with a fake `ctx`; add it to the README command table and [SETUP.md](SETUP.md) if users need it.

**Add a step template** (for example `lint`)
1. Create `templates/steps/<name>.yml` with a `{{HINT}}` line inside `run: |`.
2. Add the name to `PHASE_BY_NAME` in `src/lib/steps.js` if it should not default to `test`, and a hint in `hintFor` if you can detect something useful.
3. Document it in [STEPS.md](STEPS.md).

**Add or change a pipeline stage**
1. Edit `templates/workflow/dokstage-staging.yml`. Pass values through `env:`, never `${{ }}` inside `run:`. Run the command through `stage.mjs` so failures are recorded; add `--scan` for scanners. A check needs the `!cancelled()` condition, and `steps.mjs` lists the stage names in order.
2. Put any new action, image or tool version in `templates/versions.json` and use a `{{action:}}`, `{{image:}}` or `{{tool:}}` placeholder.
3. Add the stage name to `test/workflow.test.js` and describe it in [PIPELINE.md](PIPELINE.md).

**Add a position for steps**: add it to `POSITIONS` (and `BUILTIN`) in `templates/runtime/steps.mjs`, add its `run-steps.mjs --after=<id>` step to the workflow in the same order, and add the row to [STEPS.md](STEPS.md#where-a-step-runs). `test/run-all.test.js` checks that the two lists match.

**Add a runtime script**: put it in `templates/runtime/`. It is copied into target repos automatically (`buildBundle` lists the directory), so it may import only sibling runtime files and Node built-ins. Export its logic as functions and run only when executed directly.

**Update pinned versions**: see [PIPELINE.md](PIPELINE.md#updating-pinned-versions).

## Validating the generated workflow

A YAML parser is not enough: GitHub rejects files that are valid YAML but invalid workflows (a bad `uses:` reference, for instance), and the run just fails in 0 seconds with "workflow file issue". After changing the workflow template or the renderer, lint the **rendered** file with [actionlint](https://github.com/rhysd/actionlint):

```bash
node -e "import('./src/lib/templates.js').then(({buildBundle})=>{const f=buildBundle().find(x=>x.dest.endsWith('dokstage-staging.yml'));require('fs').writeFileSync('/tmp/dokstage-staging.yml',f.content)})"
actionlint /tmp/dokstage-staging.yml
```

`test/init.test.js` also asserts that every rendered `uses:` is `owner/name@<40-hex sha>`.

## Continuous integration

`.github/workflows/ci.yml` runs `npm test` on Node 18, 20 and 22 for every pull request and push to `main`. Like the pipeline Dokstage installs, it pins actions to commit SHAs.

## Releasing to npm

Dokstage is published as the public, unscoped package `dokstage` under the MIT licence. Check the name is still free before the very first publish (`npm view dokstage` should say "404 Not Found").

**Guard.** `npm publish` runs `prepublishOnly`: the tests, then `scripts/check-pack.mjs`, which fails if the tarball would contain repo-only paths such as `docs/`, `test/` or `.github/`. (npm matches the `files` list case-insensitively, so a stray lowercase `docs/` folder on your machine would be packed together with `Docs/`; releases from CI use a clean checkout and are not affected.)

**First publish (manual, once).**
```bash
npm login
npm test
npm pack --dry-run        # read the list: bin, src, templates, Docs/*.md, LICENSE, README.md
npm publish --access public
```

**Every later release (automatic).**
1. Bump `version` in `package.json` (semver; a change to generated pipeline files that users must re-apply is at least a minor bump).
2. Merge to `main`.
3. Create a GitHub release with tag `v<version>`. `.github/workflows/release.yml` checks the tag matches `package.json`, runs the tests, and runs `npm publish --provenance --access public`. Provenance links the published package to the exact workflow run that built it; it needs the public repository and the job's `id-token: write` permission.

The publish job runs in a GitHub **environment** called `npm`: create it under Settings → Environments, add **required reviewers** (so a release needs a second person's approval), restrict it to the `v*` tags, and store `NPM_TOKEN` (an npm automation token) there instead of as a repository secret. The workflow also refuses to publish unless the release commit is on `main`, so a release cannot point at an unreviewed branch. zizmor reports an informational note that npm's token-less **trusted publishing** is preferred; once the package exists you can configure it on npmjs.com (package settings, trusted publisher: this repository and `release.yml`) and then drop the secret.

After a release, users update their repositories with `npx dokstage@latest upgrade`, review the diff and commit it.

## Local design records

The original design document and implementation plan live in `docs/superpowers/` (note the lowercase `docs`). That folder is git-ignored and local. `Docs/` (capital D) is the documentation that ships.

## Style

Plain modern JavaScript, ES modules, two-space indent, single quotes, no dependencies. Comment only the reason for something non-obvious. Keep error messages actionable: say what is wrong and how to fix it, on one line where possible.
