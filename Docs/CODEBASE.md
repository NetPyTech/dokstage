# Dokstage codebase map: where the source code lives

A guide to where things live in the source: the CLI, the runtime scripts that run in GitHub Actions, the generated workflow, the release check and the tests. For the big picture first, read [the architecture overview](ARCHITECTURE.md).

Everything is plain ES modules (`"type": "module"`), Node 18+, with no runtime dependencies.

## Repository layout

```
dokstage/
├── bin/dokstage.js              entry point: calls main() and exits with its code
├── src/                         the CLI (runs on a developer machine)
│   ├── cli.js                   argument parsing, command dispatch, default I/O
│   ├── commands/                one file per command
│   │   ├── index.js             command registry
│   │   ├── init.js  add.js  move.js  steps.js  doctor.js  upgrade.js  dokploy.js  skill.js
│   └── lib/                     helpers shared by commands
│       ├── detect.js            test-command and migration-tool hints for `add` (the stack is detected at run time by lint-build.sh)
│       ├── env.js               reads DOKPLOY_URL / DOKPLOY_API_KEY
│       ├── exec.js              runs a command without a shell (timeout, large buffer)
│       ├── git.js               repository-root check; gitlinks (nested repos) that have no .gitmodules entry
│       ├── github.js            wrapper around the gh CLI; which runner labels are GitHub-hosted
│       ├── prompt.js            interactive prompts (muted for secrets)
│       ├── steps.js             step names, phases and step-file rendering
│       └── templates.js         pin substitution, safe file installation, the file bundle
├── templates/                   files copied into target repos
│   ├── workflow/dokstage-staging.yml   the workflow, with {{action:}} {{image:}} {{tool:}} placeholders
│   ├── runtime/                 scripts that run in CI (vendored into .dokstage/)
│   │   ├── dokploy.mjs  mini-yaml.mjs  steps.mjs  run-steps.mjs
│   │   ├── wait-deploy.mjs  health-check.mjs  stage.mjs  notify.mjs  lint-build.sh
│   │   ├── gitleaks-config.mjs  state-dir.mjs  config-check.mjs  apps.mjs  smtp.mjs
│   ├── steps/                   starting points for `dokstage add`: test.yml, e2e.yml, migrate.yml, seed.yml, smoke.yml, generic.yml
│   └── versions.json            every pinned action SHA, image digest and tool version
├── skills/dokstage/SKILL.md     the agent skill (shipped to npm); `dokstage skill` copies it for coding agents
├── test/                        node:test suites (see below)
├── scripts/check-pack.mjs       runs before `npm publish`; fails if repo-only files would be packed
├── assets/                      logo and diagrams used by the README (not shipped to npm)
├── Docs/                        user and maintainer documentation (shipped to npm)
└── .github/                     this repo's own CI and release workflows, issue forms, PR template
```

## How the code flows, from setup to deploy

Read the source in the order it runs.

**Setting up (`dokstage init`, on your computer)**
1. `bin/dokstage.js` calls `main()` in `src/cli.js`, which checks the arguments and picks a file in `src/commands/`.
2. `commands/init.js` checks `gh` (`lib/github.js`), asks the questions, and resolves the applications with `templates/runtime/dokploy.mjs`.
3. `lib/templates.js` builds the bundle (workflow and runtime, pins filled in) and writes it into your repository.
4. `lib/github.js` saves the secrets and variables.

**A push to the staging branch (in GitHub Actions)**
1. The workflow's `gate` job compares the branch. The staging job then copies `.dokstage/` to `$RUNNER_TEMP/dokstage-runtime` and runs every script below from that copy.
2. `config-check.mjs` verifies the settings and reads every step file. If it fails, the run stops here.
3. The checks run one after another, each through `stage.mjs`, even after a failure. `lint-build.sh` does the lint and build.
4. Between them, `run-steps.mjs --after=<position>` runs your steps for that place, using `steps.mjs`.
5. Only if all passed: your `pre-deploy` steps, `wait-deploy.mjs`, your `post-deploy` steps placed `after: deploy`, `health-check.mjs`, then the `post-deploy` steps placed after the health check.
6. `notify.mjs` reads the records (`stages.jsonl`) and the app results, and sends the email.

**Changing steps (`add`, `move`, `steps`)**

`lib/steps.js` offers the positions; `templates/runtime/steps.mjs` defines them and validates the files. The CLI and the pipeline use the same code, so they cannot disagree.

**Installing the agent skill (`skill`)**

`commands/skill.js` copies `skills/dokstage/SKILL.md` into the coding agents' skill folders in your home directory. It needs no repository.

## Code conventions: commands, I/O and dependency injection

- **Commands** are `async (ctx) => exitCode`. `ctx` is `{ positional, flags, cwd, env, io, deps }`. Exit codes: `0` success, `1` failure, `2` usage error, `130` Ctrl+C or Ctrl+D at a terminal prompt.
- **`io`** is `{ out(s), err(s), prompt?(question, opts) }`. Commands never touch `process.stdout` directly, so tests capture output.
- **`deps`** carries injectable collaborators: dependency injection, meaning the caller hands in the parts that talk to the outside world. They are `gh`, `createClient` and `exec`; `add` and `move` also take `isTTY`, and `skill` takes `home`. Production code uses the real ones by default; tests pass fakes. This is why no test needs a real network, `gh` or Docker.
- **Flags** are `--name`, parsed as `true`; a value (`--name=value`) is rejected, except `--after=`. The only short flag is `-h` (help). Extra positional arguments are rejected (`checkArity`).
- **Runtime scripts** export their logic as functions (`runWaitDeploy`, `checkHealth`, `runStage`, `runNotify`, `main`). They run only when executed directly, never on import, so tests can import them safely.

## CLI modules (`bin/` and `src/`)

### `bin/dokstage.js`
- Calls `main(process.argv.slice(2))` and exits with the code it returns.


### `src/cli.js`
- `parseArgs(argv) -> { command, positional, flags }`
- `checkArity(command, positional) -> string | null`: the error for extra positional arguments, or `null`.
- `main(argv, io?, deps?) -> Promise<number>`: handles `--version` and `--help`; rejects unknown commands, unknown flags, extra arguments and flags given a value (exit 2); turns an error thrown by a command into one line on stderr (exit 1).

### `src/commands/*`
| File | Command | Notes |
|---|---|---|
| `init.js` | `init` | Order matters: check `gh` readiness, gather values, resolve the Dokploy applications (one or several; asks for an environment when a name is ambiguous, and checks they all share one environment), then write files, then set secrets and variables. Nothing is written if an earlier check fails. It refuses when `.dokstage/VERSION` differs from the CLI version (run `upgrade` first), and with `--force` still refuses files newer than the CLI. On a re-run it offers the values already saved in GitHub; if `variableValues` cannot read them (`null`), any `--yes` run stops, otherwise it warns and offers the defaults. With `--yes`, `STAGING_BRANCH` and `STAGING_RUNNER` left at their defaults are not written when an org-level variable of that name exists (`listVariables`); an interactive answer is always written. With `--skip-github` it prints the `DOKPLOY_APPLICATION_ID` (one app) or the `DOKPLOY_APPS` value (several) to set by hand |
| `add.js` | `add <name>` | Validates the name, asks where to run it, refuses to overwrite (a file of that name in any case, or a write that was skipped), writes `.dokstage/steps/<name>.yml` and says the pipeline refuses the step until `run:` has real commands |
| `move.js` | `move <name>` | Rewrites `phase:` and `after:`; restores the file if the result would be rejected |
| `steps.js` | `steps` | Prints the whole pipeline with your steps in place, even when a step is unfinished; if CI would reject a step, it then reports it (`file:line`) and exits 1 |
| `doctor.js` | `doctor` | `runChecks(ctx)` returns `[{ name, ok, detail, skipped }]`; exits 1 if any `ok` is false. Includes `installed files match this CLI` (`.dokstage/VERSION` against the CLI version) |
| `upgrade.js` | `upgrade` | Re-renders the managed files with force; never touches `.dokstage/steps/`. Refuses to downgrade (installed files newer than the CLI) unless `--force`; lists `.dokstage/` files no longer shipped without deleting them, and the old test steps that now run even after a failed check. Exports `CLI_VERSION` and `compareVersions`, which `doctor` also uses |
| `dokploy.js` | `dokploy apps\|find\|id` | Thin output layer over the Dokploy client |
| `skill.js` | `skill` | Copies `skills/dokstage/SKILL.md` to `~/.agents/skills/dokstage/` and `~/.claude/skills/dokstage/` (`deps.home` in tests); prints `installed`, `updated` or `already up to date` per path. One unwritable folder does not stop the other (exit 1). Needs no repository |

### `src/lib/*`
- `detect.js`: `detectTestCommand(dir) -> string | null`, `detectMigrationTool(dir) -> { tool, command, evidence } | null`.
- `env.js`: `readDokployEnv(env) -> { baseUrl, apiKey }`; throws naming every missing variable.
- `exec.js`: `defaultExec(cmd, args, { input, cwd }) -> { status, stdout, stderr }`. Runs a command without a shell, with a 60-second timeout and a 64 MB output limit.
- `github.js`: `isGithubHostedLabel(label)` (true for `ubuntu-latest`, `windows-2025` and the like). `createGh({ exec }) -> { assertReady(dir), setSecret(repo, name, value), deleteSecret(repo, name), setVariable(...), deleteVariable(repo, name), listSecrets(repo), listVariables(repo), getVariable(repo, name), variableValues(repo), listRunners(repo) }`. `assertReady` returns `{ repo }` or throws a one-line error with the fix (a remote URL is shown without any credentials in it). `variableValues` reads the repo-level variables through `gh api` and returns `null` when it cannot. The list helpers include org-level secrets, variables and runners, and mark the result `partial` when those cannot be read. Values are passed on stdin.
- `prompt.js`: `createPrompter({ input, output, terminal, onAbort }) -> (question, { default, secret }) => Promise<string>`. `onAbort` runs on Ctrl+C or Ctrl+D at a terminal (default: exit 130); a secret's default shows as `[hidden default]`.
- `src/lib/git.js`: `findBrokenGitlinks(cwd, exec) -> string[]` (with a `failed` flag when git could not be asked), `gitlinkFix(paths)`, `repoRootProblem(cwd, exec) -> string | null`. A gitlink (mode 160000) without a `.gitmodules` entry breaks `actions/checkout`; `doctor` fails on it and `init` warns. `repoRootProblem` stops `init`, `add`, `move`, `steps` and `upgrade` outside the repository root, because GitHub only reads workflows from there.
- `steps.js`: `phaseFor(name)`, `validateStepName(name)`, `renderStep(name, { dir, phase, after })`, `choices(steps, exclude)`, `pickPosition(...)`, `positionsProblem(cwd)`, `runsDespiteFailures(name)` (the note printed when a step now runs among the checks).
- `templates.js`: `renderTemplate(text, versions)`, `installFiles({ targetDir, files, force }) -> { written, skipped }`, `buildBundle() -> [{ dest, content }]`. `installFiles` checks every destination before writing any, refuses to write through a symlink that leaves the repository, and writes LF line endings. `buildBundle` is the single definition of "the files Dokstage manages in a target repo". It never includes user step files, which is what lets `upgrade` be safe.

## Runtime modules (`templates/runtime/`)

| File | Exports | Role |
|---|---|---|
| `dokploy.mjs` | `DokployError`, `createClient`, `waitForDeploy` | API client with per-request timeout; deploy-wait that ignores known deployment ids |
| `mini-yaml.mjs` | `StepFileError`, `parseStepYaml` | Parser for the restricted step-file YAML subset |
| `steps.mjs` | `PHASES`, `POSITIONS`, `DEFAULT_AFTER`, `changesData`, `loadSteps`, `runSlot`, `pipelinePlan` | Load, validate and order step files; run one position; the planned pipeline for `steps` and the email |
| `run-steps.mjs` | `main` | Entry for `--after=<position>`; each step is its own stage; reads `DOKSTAGE_SECRETS` JSON |
| `apps.mjs` | `parseApps`, `isWorkspaceMember`, `resultsFile`, `readResults`, `writeResults`, `isHttpUrl` | The `DOKPLOY_APPS` list (several apps in one repo) and each app's outcome for the email |
| `wait-deploy.mjs` | `runWaitDeploy` | Snapshot ids, deploy, poll; one app after another when there is a list |
| `health-check.mjs` | `checkHealth`, `runHealth` | Retrying probe of `HEALTH_URL`, or of each app's health URL |
| `stage.mjs` | `runStage`, `readStages`, `parseStageArgs`, `secretValuesFrom`, `recordsFile`, `USAGE` | Run one command, stream and capture output, redact and append its record; `--scan` tells findings (`--findings-exit`, a comma-separated list) from a tool failure; `--ok-exit=<codes>` counts "nothing to scan" codes as passed, and `--hide=<regex>` replaces matching lines (such as raw secrets), and the lines that continue them (a private key's PEM block), with `[line hidden]` |
| `notify.mjs` | `parseRecipients`, `splitRecipients`, `withoutSource`, `buildEmail`, `sendEmail`, `resolveMail`, `runNotify` | Email report; picks the provider (Resend, Gmail, SMTP) from `MAIL_PROVIDER` |
| `smtp.mjs` | `sendSmtp`, `buildMime`, `addressOf`, `createTransport`, `defaultTransport` | Dependency-free SMTP client (TLS or STARTTLS, AUTH PLAIN/LOGIN) and MIME builder |
| `gitleaks-config.mjs` | `buildGitleaksConfig`, `RULE_ID` | Merges the repo's `.gitleaks.toml` with the `dokstage-credential-assignment` rule and writes the config Gitleaks uses |
| `config-check.mjs` | `checkConfig`, `runConfigCheck`, `isHttpUrl` (from `apps.mjs`) | Verifies required secrets/variables and URL values and step files; warns when the number of apps (1 for a single app) times `DEPLOY_TIMEOUT_MINUTES` reaches 45 minutes; run as the first stage |
| `state-dir.mjs` | `stateDir` | `$RUNNER_TEMP/dokstage` (or the OS temp dir), never the repo workspace |
| `lint-build.sh` | | Detects the stack (npm, pnpm or yarn; Python) and runs lint, typecheck, build, with oxlint/ruff fallbacks; picks the yarn install flag by lockfile format, runs scripts with `yarn run` under Plug'n'Play, and adds corepack's shims to `PATH` and `$GITHUB_PATH`; a missing app folder is a failure, the others still run |

These files must stay self-contained: they import only each other and Node built-ins, because they are copied alone into target repos.

## Release check (`scripts/`)

`scripts/check-pack.mjs` runs in `prepublishOnly`, after the tests. It lists what `npm pack --dry-run` would ship and refuses to publish if that includes `docs/`, `test/`, `tests/`, `.github/`, `.superpowers/` or `scripts/`. It exports `UNWANTED`, `findUnwanted(paths)` and `npmInvocation(env, platform)` (how to call npm on every OS, including Windows, where `npm` is a `.cmd` file) so `test/package.test.js` can test them.

## The generated GitHub Actions workflow

`templates/workflow/dokstage-staging.yml` is rendered by `renderTemplate` using `templates/versions.json`. Placeholders: `{{action:owner/name}}` (commit SHA), `{{image:name}}` (digest-pinned image), `{{tool:name}}` (version string). An unknown placeholder throws, so a forgotten pin cannot ship. See [PIPELINE.md](PIPELINE.md) for the stages.

## Tests (`test/`)

| File | Covers |
|---|---|
| `cli.test.js` | argument parsing, dispatch, usage, version, the `skill` command |
| `detect.test.js` | test-command and migration-tool hints |
| `dokploy.test.js` | client, flattening, timeouts, deploy wait |
| `dokploy-cmd.test.js` | `dokploy` command and env reading |
| `steps-runtime.test.js` | YAML subset, loading, ordering, secret filtering, phase running |
| `add-steps.test.js` | `add` and `steps` commands, name validation |
| `run-all.test.js` | every check runs and is reported, deploy only if all passed, step positions, `move`, the email list |
| `runtime-scripts.test.js` | config check, wait-deploy, health check, stage runner, notifier |
| `mail.test.js` | SMTP client against a fake server, MIME, provider choice, notifier wiring |
| `workflow.test.js` | workflow safety rules: pins, no injection, stage names, gating |
| `init.test.js` | `gh` wrapper, template rendering, safe file installation, `init` flows |
| `upgrade-doctor.test.js` | `upgrade` and `doctor` |
| `e2e.test.js` | init > add > steps > upgrade in a temp repo; nothing hardcoded; docs present; `npm pack` contents |
| `review-fixes.test.js` | regression tests for issues found in review |
| `gitleaks-config.test.js` | the Gitleaks config built at run time: your `.gitleaks.toml` kept, the Dokstage rule added once; catches real-looking keys (needs the `gitleaks` binary, set `GITLEAKS_BIN`) |
| `git-lib.test.js` | nested repositories (gitlinks with no `.gitmodules` entry): the helper, `doctor` and `init` |
| `multi-app.test.js` | several applications: the list, deploy order, health, email, `init`, `doctor`, lint and build per folder |
| `multi-app-pipeline.test.js` | the installed pipeline end to end against a fake Dokploy: the workflow's own commands and env, one app and several |
| `lint-build.test.js` | the lint, typecheck and build stage: never runs `npx tsc` |
| `lint-build-pm.test.js` | the lint and build stage installs with pnpm, yarn or npm to match the lockfile |
| `docs-structure.test.js` | README order and links, doc titles, runner and uninstall docs, logo and diagrams; this file lists every source, template, script and test file; the agent skill's commands, flags, positions and safety rules; `release.yml` provenance, `npm` environment and merge-base check |
| `public-hygiene.test.js` | no real-looking IP addresses or private names in files that would be published |
| `package.test.js` | package metadata, docs set, doc links, this repo's own workflows, the pre-publish guard (`check-pack.mjs`) |
| `helpers.js` | `makeRepo(files)` creates a temp directory tree |
