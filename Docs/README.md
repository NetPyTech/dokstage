# Dokstage documentation: guides and reference

Dokstage adds a staging CI/CD pipeline for Dokploy to a GitHub repository. On every push to your staging branch, a GitHub Actions workflow scans the code, runs your tests, deploys to Dokploy, checks that the app answers and emails you the result. These pages explain how to set it up, run it on your own servers, configure every setting and extend it with your own steps.

**New here?** Start with the [step-by-step setup guide](../README.md) in the project README. It takes you through the whole setup in order: install, log in to GitHub, connect your repository, choose a runner, check, push, and optionally add tests and migrations. The pages below go deeper.

**Using a coding agent** such as Claude Code, Codex or Cursor? See the [quick start with your AI coding agent](../README.md#quick-start-with-your-ai-coding-agent).

## Set up and run the staging pipeline

For anyone who sets up Dokstage in a repository or keeps it running. Read them roughly in this order.

| Page | Read it when |
|---|---|
| [Setup guide](../README.md) | **Start here.** The whole setup in seven steps, each with a check that it worked |
| [Self-hosted runners](RUNNER.md) | You want to run the pipeline on your own VM, serve several repositories from one VM, use an organization runner, or fix a runner problem |
| [Settings reference](SETUP.md) | You need every secret and variable, several Dokploy applications in one repository, what blocks a deploy, or key rotation |
| [Email reports](EMAIL.md) | You want the pipeline report by email through Resend, Gmail or another SMTP server |
| [Troubleshooting](TROUBLESHOOTING.md) | Something failed: symptoms and fixes, in the order you meet them |
| [Upgrading](UPGRADING.md) | You already use Dokstage and are moving to a newer version |

## Understand and extend the pipeline

For anyone who wants to know what a run does, or add to it.

| Page | Read it when |
|---|---|
| [Pipeline reference](PIPELINE.md) | You want to know what each stage does and what makes it fail: Gitleaks and TruffleHog secret scanning, OSV-Scanner, Semgrep, Trivy, zizmor workflow security, lint and build, the Dokploy deploy, the health check after deploy and the email |
| [Custom CI steps](STEPS.md) | You want to add tests, database migrations before deploy, seed data or smoke tests: the step file format, where a step runs, secrets, and the `dokstage add`, `move` and `steps` commands |

## Change Dokstage itself

For contributors who work on the Dokstage source code.

| Page | Read it when |
|---|---|
| [Architecture](ARCHITECTURE.md) | You want to know how the pieces fit together, why, and the security model |
| [Codebase map](CODEBASE.md) | You want a map of the source code: every command, template and runtime script |
| [Development](DEVELOPMENT.md) | You are changing Dokstage: tests, local install, releasing to npm |

Also in the repository: the [contributing guide](../CONTRIBUTING.md), the [security policy](../SECURITY.md) and the [code of conduct](../CODE_OF_CONDUCT.md).
