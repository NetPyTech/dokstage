# Email reports for Dokstage: Resend, Gmail and any SMTP server

Every run of the Dokstage pipeline can end with an HTML email report: the status, the repository, branch and commit, the result of every stage and step, and for a failure the error output of each one that failed. This page shows how to set it up with Resend, Gmail or any other SMTP server, how to check that it works, and what to do when no email arrives.

Email is optional. A send that fails is only a `::warning::` (a yellow warning line in the GitHub Actions log) in the Notify step: it never turns a good deploy red.

## Choose an email service

`dokstage init` asks **Email reports through resend, gmail, smtp or none**, then asks only the questions for that service. A blank answer leaves the email settings as they are; `none` switches email off.

| Service | You need | Settings it stores |
|---|---|---|
| `resend` | A [Resend](https://resend.com) API key, a sender address verified in Resend, the recipients | variable `MAIL_PROVIDER`; secrets `RESEND_API_KEY`, `MAIL_FROM`, `MAIL_TO` |
| `gmail` | Your Gmail address, a Google app password, the recipients | variable `MAIL_PROVIDER`; secrets `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`, `MAIL_TO` |
| `smtp` | Host, port, optional user and password, a sender, the recipients | variables `MAIL_PROVIDER`, `SMTP_HOST`, `SMTP_PORT`; secrets `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`, `MAIL_TO` |
| `none` | Nothing | variable `MAIL_PROVIDER` |

Passwords, keys and addresses are GitHub **secrets**. The service name, host and port are not sensitive, so they are **variables**: as secrets, GitHub would hide words like `smtp` and `587` everywhere in the job log, including the diagnostics at the end of this page. The workflow's Notify step hands them all to `notify.mjs`, run from the copy of `.dokstage/` the job makes at its start.

Type these values into `dokstage init` in your own terminal, or set them with `gh secret set`. Never paste an API key or password into a chat, an issue or a commit.

## Send reports with Resend

1. In the Resend dashboard, create an API key and verify the domain (or address) you send from.
2. Run `dokstage init` and answer `resend`.
3. Paste the API key, then give the sender (for example `ci@example.com`) and the recipients, comma separated.

## Send reports with Gmail (Gmail app password)

Google does not accept your normal password for this. Use an **app password**: a separate 16-letter password that lets one program send mail from your account.

1. Turn on 2-step verification for the Google account.
2. Open [Google app passwords](https://myaccount.google.com/apppasswords) and create a password. Google shows it as four groups of four letters; spaces are fine, Dokstage removes them.
3. Run `dokstage init` and answer `gmail`.
4. Give your Gmail address, the app password, then the recipients.

Dokstage sends through `smtp.gmail.com` on port 465 and uses your Gmail address as the sender. A Google Workspace account works the same way if its admin allows app passwords.

## SMTP email notifications with any other mail server

Use `smtp` for Microsoft 365, Amazon SES, Mailgun, Brevo, Postmark, your own server: anything that speaks SMTP (the standard protocol for sending email).

1. Run `dokstage init` and answer `smtp`.
2. Give the host (for example `smtp.office365.com`), the port, the user and password (leave both blank for a relay that needs no login), the sender and the recipients.

How Dokstage talks to the server:

- **Port 465**: encrypted with TLS from the first byte.
- **Any other port** (default 587; also 25 and 2525): the server must offer STARTTLS (a command that switches a plain connection to an encrypted one). Dokstage upgrades the connection **before** it sends the login. If STARTTLS is not offered it sends nothing and warns you, so a password never travels unencrypted.
- **Login**: AUTH PLAIN, or AUTH LOGIN if that is all the server offers. Leave the user blank only for a relay that needs no login. If you give a user, a password is required.
- **Sender**: the address (or `Name <address>`) must be one the server allows you to send from.
- **Private certificate authority** (a mail server with its own certificate): the connection is refused unless the runner trusts that certificate. On a self-hosted runner set `NODE_EXTRA_CA_CERTS=/path/to/ca.pem` in the runner's environment, for example in the `.env` file in the runner folder, then restart the runner.
- **Typos in the recipients**: `dokstage init` refuses a `MAIL_TO` with an invalid address and names it. If one gets in later (edited by hand), the pipeline skips it with a `::warning::` and still sends to the others.
- **Refused recipient**: if the server refuses one address (`550`), nothing is sent, so the other recipients get no report either. Fix or remove that address.

## Set up email without questions (`init --yes`)

Set the email values as environment variables, together with the Dokploy values `init --yes` always needs ([Every value init reads](SETUP.md#every-value-init-reads)). Run this in your own terminal:

```bash
MAIL_PROVIDER=gmail SMTP_USER=me@gmail.com SMTP_PASSWORD="abcd efgh ijkl mnop" MAIL_TO=team@example.com dokstage init --yes
```

For `smtp` also set `SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM` and, if the server needs a login, `SMTP_USER` and `SMTP_PASSWORD`. For `resend` set `RESEND_API_KEY`, `MAIL_FROM` and `MAIL_TO`. Without `MAIL_PROVIDER`, a `RESEND_API_KEY` alone picks `resend` only when the repository has no email service saved yet, or already uses Resend; to switch a saved service to Resend, set `MAIL_PROVIDER=resend`. `MAIL_TO` takes `a@x.com, b@x.com`, a JSON array, or addresses separated by semicolons or spaces.

## Check that email works

1. Push to your staging branch (or, in the **Actions** tab, run the workflow by hand on that branch).
2. Open the run, then the **Notify** step at the end of the job.

**You should see:** `Email sent to N recipient(s) through gmail` (or `resend`, `smtp`), and the report in the recipients' inboxes. If the step shows a warning instead, see [If no email arrives](#if-no-email-arrives).

## What the email report contains

- **Three states**, each with its own colour, subject and headline: `✅ [PASSED]`, `🚨 [FAILED]` and `⚠️ [CANCELLED]` (a job that was cancelled or timed out).
- **At a glance:** a status badge, a one-line headline (for example "The staging pipeline failed at Dokploy deploy"), then repository, branch, commit (linked, with its message) and author. A run cancelled or timed out while no stage was running says "The job was cancelled or timed out between stages" (or "before any stage ran").
- **Every stage and step**, marked passed (✓), failed (✕), cancelled (! with `(cancelled)`) or not run (– with `(not run)`), so you see all problems of one push together.
- **For a failure:** the failed stages in a highlighted box and the last lines of each (60 for one failure, 40 each for several), with terminal colour codes removed. Their full output is attached as `stage.log`.
- **One button** opens the workflow run.
- **Everywhere:** light and dark mode, a layout that fits a phone, a short preview line in the inbox list, and a plain-text copy for mail programs that do not show HTML. Nothing is loaded from the internet, so there are no tracking pixels and no blocked images.

With [several applications](SETUP.md#several-applications-in-one-repo), the report also has an **Apps** part: one line per app with its deploy result (`deployed`, `failed`, `skipped`, `unfinished`) and, after the health check, `healthy` or `unhealthy`.

**Source code is left out.** Scanners and linters quote the lines they flag, which can contain a hardcoded secret, so the email replaces those lines with `[source lines not emailed]`. If a secrets scan fails, only the secrets scanners' output (which hides the secret) is emailed. The full output is in the workflow run. This lowers the risk but cannot remove it: a tool can still repeat a value in an ordinary message.

## Switch email off or change the service

- Run `dokstage init` again and answer `none` (or another service). Choosing a service also **removes the email secrets that service does not use**, and any optional value you left blank (for example an old Gmail login when you move to a relay without one), so nothing stale is sent to the new server. `none` and a blank answer remove nothing.
- Or set it by hand: `gh variable set MAIL_PROVIDER --body none`.
- To remove every email secret, see **Uninstall** in the [README](../README.md#uninstall).

## Older setups that only use Resend

Pipelines set up with Resend only (`RESEND_API_KEY`, `RESEND_TO_EMAILS`, `RESEND_FROM_EMAIL`) keep working unchanged: with no `MAIL_PROVIDER`, a `RESEND_API_KEY` means `resend`, and `MAIL_FROM` and `MAIL_TO` fall back to the old names (for Resend only). Run `dokstage upgrade` to get the new workflow and notifier, and `dokstage init` to move to the new names. A script that runs `RESEND_API_KEY=... dokstage init --yes` without a sender and recipients still succeeds: it prints a warning and leaves email unset.

## If no email arrives

The Notify step log says why. Common messages:

| Message | Meaning and fix |
|---|---|
| `Email notifications are off` | The `MAIL_PROVIDER` variable is unset (and there is no `RESEND_API_KEY`), or it is `none`. Run `dokstage init` and choose a service |
| `MAIL_PROVIDER is "..." but must be resend, gmail, smtp or none` | The variable has a typo. Fix it with `gh variable set MAIL_PROVIDER --body gmail` (or your service) |
| `MAIL_PROVIDER=smtp needs SMTP_HOST, MAIL_TO ...` | A setting of the chosen service is missing or invalid. The message names it |
| `Ignoring 1 invalid entry in MAIL_TO` (or `N invalid entries`) | That many recipients are not valid addresses. The message does not show them, because `MAIL_TO` is a secret: check it with the person who set it, or set it again with `gh secret set MAIL_TO`. The others still get the report |
| `SMTP login failed: 535 ...` | Wrong user or password. For Gmail use an app password, not your normal password |
| `does not offer STARTTLS` | Use port 465, or a server that offers STARTTLS |
| `offers no login method I support (PLAIN or LOGIN)` | The server only accepts another login method. Use a different SMTP server or a relay |
| `SMTP RCPT TO (recipient N) failed: 550` | The server refused the Nth address in `MAIL_TO` (the address itself is not shown, because `MAIL_TO` is a secret) |
| `SMTP timed out after 30000ms` | The server is unreachable from the runner; outgoing SMTP ports are sometimes blocked on a network |
| A certificate error such as `self-signed certificate` | The mail server uses a private certificate authority. See **Private certificate authority** above |
| `Resend returned HTTP 4xx: ...` | Resend rejected the email; the text after the colon says why, often a sender domain that is not verified or a wrong API key. Any address in it shows as `<recipient>` or `<sender>`, because `MAIL_TO` and `MAIL_FROM` are secrets |
| `Cannot send the email report: Node.js or the Dokstage scripts are missing` | The job failed before checkout, Node setup or the step that copies the Dokstage scripts finished. Open the run to see the first failed step |

A push can also end without a report when you push several times quickly: GitHub cancels a queued run that a newer push replaces, before it starts. The newest run reports. See also [more reasons no email arrived](TROUBLESHOOTING.md#why-did-no-email-arrive).
