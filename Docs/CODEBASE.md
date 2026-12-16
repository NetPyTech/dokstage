# Dokstage codebase map: where the source code lives

A guide to where things live in the source: the CLI, the runtime scripts that run in GitHub Actions, the generated workflow and the tests. For the big picture first, read [ARCHITECTURE.md](ARCHITECTURE.md).

Everything is plain ES modules (`"type": "module"`), Node 18+, no runtime dependencies.

```
dokstage/
├── bin/dokstage.js              entry point: calls main() and exits with its code
├── src/                         the CLI (runs on a developer machine)
│   ├── cli.js                   argument parsing, command dispatch, default I/O
│   ├── commands/                one file per command
│   │   ├── index.js             command registry
│   │   ├── init.js  add.js  move.js  steps.js  doctor.js  upgrade.js  dokploy.js
│   └── lib/                     helpers shared by commands
│       ├── detect.js            stack, test-command and migration-tool detection
│       ├── env.js               reads DOKPLOY_URL / DOKPLOY_API_KEY
│       ├── exec.js              runs a command without a shell (timeout, large buffer)
│       ├── git.js               finds gitlinks (nested repos) that have no .gitmodules entry
│       ├── github.js            wrapper around the gh CLI
│       ├── prompt.js            interactive prompts (muted for secrets)
│       ├── steps.js             step names, phases and step-file rendering
│       └── templates.js         pin substitution, file installation, the file bundle
├── templates/                   files copied into target repos
│   ├── workflow/dokstage-staging.yml   the workflow, with {{action:}} {{image:}} {{tool:}} placeholders
│   ├── runtime/                 scripts that run in CI (vendored into .dokstage/)
│   │   ├── dokploy.mjs  mini-yaml.mjs  steps.mjs  run-steps.mjs
│   │   ├── wait-deploy.mjs  health-check.mjs  stage.mjs  notify.mjs  lint-build.sh
│   │   ├── gitleaks-config.mjs  state-dir.mjs  config-check.mjs  apps.mjs
│   ├── steps/                   starting points for `dokstage add`: test.yml, e2e.yml, migrate.yml, seed.yml, smoke.yml, generic.yml
│   └── versions.json            every pinned action SHA, image digest and tool version
├── test/                        node:test suites (see below)
├── scripts/check-pack.mjs       runs before `npm publish`; fails if repo-only files would be packed
├── assets/                      logo and diagrams used by the README (not shipped to npm)
├── Docs/                        user and maintainer documentation (shipped to npm)
└── .github/                     this repo's own CI and release workflows, issue forms, PR template
```

## How the code flows

Read the source in the order it runs.

**Setting up (`dokstage init`, on your computer)**
1. `bin/dokstage.js` calls `src/cli.js`, which checks the arguments and picks a file in `src/commands/`.
2. `commands/init.js` checks `gh` (`lib/github.js`), asks the questions, and resolves the applications with `templates/runtime/dokploy.mjs`.
3. `lib/templates.js` builds the bundle (workflow and runtime, pins filled in) and writes it into your repository.
4. `lib/github.js` saves the secrets and variables.

**A push to the staging branch (in GitHub Actions)**
1. The workflow's `gate` job compares the branch.
2. `config-check.mjs` verifies the settings and reads every step file. If it fails, the run stops here.
3. The checks run one after another, each through `stage.mjs`, even after a failure. `lint-build.sh` does the lint and build.
4. Between them, `run-steps.mjs --after=<position>` runs your steps for that place, using `steps.mjs`.
5. Only if all passed: your `pre-deploy` steps, `wait-deploy.mjs`, `health-check.mjs`, your `post-deploy` steps.
6. `notify.mjs` reads the records (`stages.jsonl`) and the app results, and sends the email.

**Changing steps (`add`, `move`, `steps`)**
`lib/steps.js` offers the positions, `templates/runtime/steps.mjs` defines them and validates the files. The CLI and the pipeline use the same code, so they cannot disagree.

## Conventions

- **Commands** are `async (ctx) => exitCode`. `ctx` is `{ positional, flags, cwd, env, io, deps }`. Exit codes: `0` success, `1` failure, `2` usage error.
- **`io`** is `{ out(s), err(s), prompt?(question, opts) }`. Commands never touch `process.stdout` directly, so tests capture output.
- **`deps`** carries injectable collaborators (`gh`, `createClient`, `exec`). Production code defaults them; tests pass fakes. This is how nothing needs a real network, `gh` or Docker in tests.
- **Flags** are `--name`, parsed as `true`; a value (`--name=value`) is rejected, except `--after=`. The only short flag is `-h` (help). Extra positional arguments are rejected (`checkArity`).
- **Runtime scripts** export their logic as functions (`runWaitDeploy`, `checkHealth`, `runStage`, `runNotify`, `main`) and only run on import when executed directly, so tests import them safely.

## CLI modules

### `src/cli.js`
- `parseArgs(argv) -> { command, positional, flags }`
- `main(argv, io?, deps?) -> Promise<number>`; handles `--version`, `--help`, unknown commands (usage on stderr, exit 2).

### `src/commands/*`
| File | Command | Notes |
|---|---|---|
| `init.js` | `init` | Order matters: check `gh` readiness, gather values, resolve the Dokploy application, then write files, then set secrets and variables. Nothing is written if an earlier check fails |
| `add.js` | `add <name>` | Validates the name, asks where to run it, refuses to overwrite, writes `.dokstage/steps/<name>.yml` |
| `move.js` | `move <name>` | Rewrites `phase:` and `after:`; restores the file if the result would be rejected |
| `steps.js` | `steps` | Prints the whole pipeline with your steps in place; step-file errors with `file:line` |
| `doctor.js` | `doctor` | `runChecks(ctx)` returns `[{ name, ok, detail, skipped }]`; exits 1 if any `ok` is false |
| `upgrade.js` | `upgrade` | Re-renders the managed files with force; never touches `.dokstage/steps/` |
| `dokploy.js` | `dokploy apps\|find\|id` | Thin output layer over the Dokploy client |

### `src/lib/*`
- `detect.js`: `detectTestCommand(dir) -> string | null`, `detectMigrationTool(dir) -> { tool, command, evidence } | null`.
- `env.js`: `readDokployEnv(env) -> { baseUrl, apiKey }`; throws naming every missing variable.
- `github.js`: `createGh({ exec }) -> { assertReady(dir), setSecret(repo, name, value), setVariable(...), listSecrets(repo), listVariables(repo), getVariable(repo, name), variableValues(repo), listRunners(repo) }`. `assertReady` returns `{ repo }` or throws a one-line error with the fix. Values are passed on stdin.
- `prompt.js`: `createPrompter({ input, output, terminal }) -> (question, { default, secret }) => Promise<string>`.
- `src/lib/git.js`: `findBrokenGitlinks(cwd, exec) -> string[]`, `gitlinkFix(paths)`. A gitlink (mode 160000) without a `.gitmodules` entry breaks `actions/checkout`; `doctor` fails on it and `init` warns.
- `steps.js`: `phaseFor(name)`, `validateStepName(name)`, `renderStep(name, { dir, phase, after })`, `choices(steps, exclude)`, `pickPosition(...)`, `positionsProblem(cwd)`.
- `templates.js`: `renderTemplate(text, versions)`, `installFiles({ targetDir, files, force }) -> { written, skipped }`, `buildBundle() -> [{ dest, content }]`. `buildBundle` is the single definition of "the files Dokstage manages in a target repo". It never includes user step files, which is what lets `upgrade` be safe.

## Runtime modules (`templates/runtime/`)

| File | Exports | Role |
|---|---|---|
| `dokploy.mjs` | `DokployError`, `createClient`, `waitForDeploy` | API client with per-request timeout; deploy-wait that ignores known deployment ids |
| `mini-yaml.mjs` | `StepFileError`, `parseStepYaml` | Parser for the restricted step-file YAML subset |
| `steps.mjs` | `PHASES`, `POSITIONS`, `loadSteps`, `runSlot`, `pipelinePlan` | Load, validate and order step files; run one position; the planned pipeline for `steps` and the email |
| `run-steps.mjs` | `main` | Entry for `--after=<position>`; each step is its own stage; reads `DOKSTAGE_SECRETS` JSON |
| `apps.mjs` | `parseApps`, `isWorkspaceMember`, `readResults`, `writeResults`, `isHttpUrl` | The `DOKPLOY_APPS` list (several apps in one repo) and each app's outcome for the email |
| `wait-deploy.mjs` | `runWaitDeploy` | Snapshot ids, deploy, poll; one app after another when there is a list |
| `health-check.mjs` | `checkHealth`, `runHealth` | Retrying probe of `HEALTH_URL`, or of each app's health URL |
| `stage.mjs` | `runStage`, `readStages` | Run one command, stream and capture output, append its record; `--scan` tells findings from a tool failure |
| `notify.mjs` | `parseRecipients`, `buildEmail`, `sendEmail`, `resolveMail`, `runNotify` | Email report; picks the provider (Resend, Gmail, SMTP) from `MAIL_PROVIDER` |
| `smtp.mjs` | `sendSmtp`, `buildMime`, `addressOf` | Dependency-free SMTP client (TLS or STARTTLS, AUTH PLAIN/LOGIN) and MIME builder |
| `gitleaks-config.mjs` | `buildGitleaksConfig`, `RULE_ID` | Merges the repo's `.gitleaks.toml` with the `dokstage-credential-assignment` rule and writes the config Gitleaks uses |
| `config-check.mjs` | `checkConfig`, `runConfigCheck` | Verifies required secrets/variables and URL values and step files; run as the first stage |
| `state-dir.mjs` | `stateDir` | `$RUNNER_TEMP/dokstage` (or the OS temp dir), never the repo workspace |
| `lint-build.sh` | | Project lint, typecheck, build, with oxlint/ruff fallbacks |

These files must stay self-contained: they import only each other and Node built-ins, because they are copied alone into target repos.

## The generated workflow

`templates/workflow/dokstage-staging.yml` is rendered by `renderTemplate` using `templates/versions.json`. Placeholders: `{{action:owner/name}}` (commit SHA), `{{image:name}}` (digest-pinned image), `{{tool:name}}` (version string). An unknown placeholder throws, so a forgotten pin cannot ship. See [PIPELINE.md](PIPELINE.md) for the stages.

## Tests (`test/`)

| File | Covers |
|---|---|
| `cli.test.js` | argument parsing, dispatch, usage, version |
| `detect.test.js` | stack, test and migration detection |
| `dokploy.test.js` | client, flattening, timeouts, deploy wait |
| `dokploy-cmd.test.js` | `dokploy` command and env reading |
| `steps-runtime.test.js` | YAML subset, loading, ordering, secret filtering, phase running |
| `add-steps.test.js` | `add` and `steps` commands, name validation |
| `run-all.test.js` | every check runs and is reported, deploy only if all passed, step positions, `move`, the email list |
| `runtime-scripts.test.js` | wait-deploy, health check, stage runner, notifier |
| `mail.test.js` | SMTP client against a fake server, MIME, provider choice, notifier wiring |
| `workflow.test.js` | workflow safety rules: pins, no injection, stage names, gating |
| `init.test.js` | `gh` wrapper, template rendering, `init` flows |
| `upgrade-doctor.test.js` | `upgrade` and `doctor` |
| `e2e.test.js` | init > add > steps > upgrade in a temp repo; nothing hardcoded; docs present; `npm pack` contents |
| `review-fixes.test.js` | regression tests for issues found in review |
| `gitleaks-config.test.js` | the Gitleaks config built at run time: your `.gitleaks.toml` kept, the Dokstage rule added once; catches real-looking keys (needs the `gitleaks` binary, set `GITLEAKS_BIN`) |
| `git-lib.test.js` | nested repositories (gitlinks with no `.gitmodules` entry): the helper, `doctor` and `init` |
| `multi-app.test.js` | several applications: the list, deploy order, health, email, `init`, `doctor`, lint and build per folder |
| `multi-app-pipeline.test.js` | the installed pipeline end to end against a fake Dokploy: the workflow's own commands and env, one app and several |
| `lint-build.test.js` | the lint, typecheck and build stage: never runs `npx tsc` |
| `lint-build-pm.test.js` | the lint and build stage installs with pnpm, yarn or npm to match the lockfile |
| `docs-structure.test.js` | README order and links, doc titles, runner and uninstall docs, logo and diagrams |
| `public-hygiene.test.js` | no real-looking IP addresses or private names in files that would be published |
| `package.test.js` | package metadata, docs set, doc links, this repo's own workflows |
| `helpers.js` | `makeRepo(files)` creates a temp directory tree |
