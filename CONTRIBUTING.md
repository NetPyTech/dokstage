# Contributing to Dokstage

Thanks for helping. Dokstage is an open-source project by [NetPy Technologies](https://netpy.in), released under the [MIT licence](LICENSE).

## Getting set up

```bash
git clone https://github.com/NetPyTech/dokstage.git
cd dokstage
npm test          # no install step: there are no dependencies
```

Node 18 or newer is required. A few tests drive the real Gitleaks binary; they skip unless `GITLEAKS_BIN` points at one (CI runs them with a pinned, checksum-verified copy):

```bash
GITLEAKS_BIN=/path/to/gitleaks npm test
```

To try your changes in another repository, see "Setup" in [Docs/DEVELOPMENT.md](Docs/DEVELOPMENT.md). Start with [Docs/ARCHITECTURE.md](Docs/ARCHITECTURE.md) and [Docs/CODEBASE.md](Docs/CODEBASE.md) to learn how the pieces fit.

## How we work

- **Tests first.** Write the failing test, watch it fail for the right reason, then make it pass. Bug fixes get a regression test.
- **Zero runtime dependencies.** The package uses Node built-ins only; please do not add dependencies.
- **Keep the pipeline safe.** Pin new actions to a full commit SHA and scanner images to a digest (`templates/versions.json`), never put `${{ }}` expressions inside `run:` bodies, and never pass secrets on command lines.
- **Lint the workflow.** After changing `templates/workflow/dokstage-staging.yml`, check the rendered file with `actionlint` and `zizmor` (see `Docs/DEVELOPMENT.md`).
- **Update the docs** in `Docs/` and the README when behaviour changes.
- **No secrets, ever.** Use obviously fake values in tests and examples. The test `test/public-hygiene.test.js` fails if a known private identifier slips in.

## Pull requests

1. Fork and create a branch.
2. Make the change with tests and docs.
3. Run `npm test`.
4. Open a pull request using the template and describe what changed and why.

## Reporting bugs and ideas

Use the issue forms. For security problems, do **not** open an issue; follow [SECURITY.md](SECURITY.md).

By contributing you agree that your contributions are licensed under the MIT licence, and you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
