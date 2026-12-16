# Dokstage documentation: guides and reference

Dokstage adds a staging CI/CD pipeline for Dokploy to a GitHub repository. These pages cover setup, self-hosted runners, every setting, each pipeline stage, and how the project is built.

New here? Start with the [project README](../README.md). It is the whole setup in order: install, log in to GitHub, connect your repository, choose a runner, check, push. The pages below go deeper.

## Using Dokstage

| Read | When |
|---|---|
| [../README.md](../README.md) | **Start here.** The whole setup in seven steps, each with a check |
| [RUNNER.md](RUNNER.md) | You want to run the pipeline on your own VM, serve several repositories from one VM, use an organization runner, or fix a runner problem |
| [SETUP.md](SETUP.md) | You need the reference: every secret and variable, what blocks a deploy, key rotation |
| [TROUBLESHOOTING.md](TROUBLESHOOTING.md) | Something failed: symptoms and fixes, in the order you meet them |
| [UPGRADING.md](UPGRADING.md) | You already use Dokstage and are moving to a newer version |
| [PIPELINE.md](PIPELINE.md) | You want to know what each pipeline stage does, how deploy-and-wait works, or how to update pinned versions |
| [STEPS.md](STEPS.md) | You want to add tests, database migrations or custom steps: the file format, and adding environment variables |
| [EMAIL.md](EMAIL.md) | You want email reports through Resend, Gmail or another SMTP server |

## Understanding and changing Dokstage

| Read | When |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | You want to know how the pieces fit together, why, and the security model |
| [CODEBASE.md](CODEBASE.md) | You want a map of the source code |
| [DEVELOPMENT.md](DEVELOPMENT.md) | You are changing Dokstage: tests, local install, releasing to npm |

Also in the repository: [Contributing](../CONTRIBUTING.md), [Security policy](../SECURITY.md) and [Code of Conduct](../CODE_OF_CONDUCT.md).
