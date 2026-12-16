# Contributing to Dokstage

Thanks for helping. Dokstage is an open-source project by [NetPy Technologies](https://netpy.in), released under the [MIT licence](LICENSE). This page covers how to set up, make a change, open a pull request and report problems. [The development guide](Docs/DEVELOPMENT.md) has the full detail.

## Set up your development environment

You need Node 18 or newer and git. There is no install step, because Dokstage has no dependencies.

```bash
git clone https://github.com/NetPyTech/dokstage.git
cd dokstage
npm test          # no install step: there are no dependencies
```

A few tests drive the real Gitleaks binary. They are skipped unless `GITLEAKS_BIN` points at one or `gitleaks` is on your `PATH` (CI runs them with a pinned, checksum-verified copy):

```bash
GITLEAKS_BIN=/path/to/gitleaks npm test
```

To try your changes in another repository, see [try your changes in another repository](Docs/DEVELOPMENT.md#try-your-changes-in-another-repository). To learn how the pieces fit, start with [the architecture overview](Docs/ARCHITECTURE.md) and [the codebase map](Docs/CODEBASE.md).

## Contribution guidelines

- **Tests first.** Write the failing test, watch it fail for the right reason, then make it pass. Bug fixes get a regression test.
- **Zero runtime dependencies.** The package uses Node built-ins only; please do not add dependencies.
- **Keep the pipeline safe.** Pin new actions to a full commit SHA and scanner images to a digest (`templates/versions.json`). Never put `${{ }}` expressions inside `run:` bodies, and never pass secrets on command lines.
- **Lint the workflow.** After changing `templates/workflow/dokstage-staging.yml`, check the rendered file with `actionlint` and `zizmor` (see [validate the generated workflow](Docs/DEVELOPMENT.md#validate-the-generated-workflow-with-actionlint-and-zizmor)).
- **Update the docs** in `Docs/` and the README when behaviour changes. Name any new source, template, script or test file in `Docs/CODEBASE.md`, and update `skills/dokstage/SKILL.md` if a command or flag it mentions changes; tests check both.
- **No secrets, ever.** Use obviously fake values in tests and examples. The test `test/public-hygiene.test.js` fails if a known private identifier slips in.

## Open a pull request

1. Fork the repository and create a branch.
2. Make the change, with tests and docs.
3. Run `npm test`.
4. Open a pull request against `main` using the template, and describe what changed and why.

CI runs `npm test` on Node 18, 20 and 22 for every pull request. Maintainers publish releases to npm as described in [release a new version to npm](Docs/DEVELOPMENT.md#release-a-new-version-to-npm).

## Report bugs and request features

Use the issue forms. For security problems, do **not** open an issue; follow [the security policy](SECURITY.md).

By contributing you agree that your contributions are licensed under the MIT licence, and you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
