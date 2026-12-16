# Upgrading Dokstage

In each repository that uses Dokstage:

```bash
npm install -g dokstage@latest
dokstage upgrade          # rewrites the workflow and .dokstage/; your step files are not touched
git diff                  # read what changed
dokstage steps            # also reports step files the new version rejects
git add .github .dokstage && git commit -m "Upgrade Dokstage" && git push
```

`dokstage --version` shows what you have installed; `.dokstage/VERSION` shows what a repository has.

## From 0.2 to 0.3

| What changed | What you do |
|---|---|
| Warn mode is gone: `SCAN_MODE` no longer exists, and every finding blocks the deploy | Expect the first run to report findings. Fix them or [record them in ignore files](SETUP.md#scanners-what-blocks-a-deploy). Remove the old variable with `gh variable delete SCAN_MODE` |
| Every check runs even after one fails; nothing is migrated or deployed unless all passed | Nothing |
| `required: false` is rejected | Delete that line from your step files |
| Steps can be placed with `after:`, `dokstage add` and `dokstage move` | Read the next row before you push |
| A `test` step now runs even when another check fails. 0.2 saved every custom name this way, including ones such as `db-push` or `deploy-worker` | `dokstage upgrade` lists these steps. Move each one that changes something: `dokstage move <name> --after=checks`. Names containing migrate or seed also stop the run until you do this (or add `after: lint-build` to keep it among the checks) |
| The email lists every stage and step | Nothing |
| Trivy now reads a `.trivyignore` in the repository root | Nothing |
| Running steps by hand uses `--after=<position>`, not `--phase=` | Update any script of your own |

## From one application to several

See [Changing the list](SETUP.md#changing-the-list): run `dokstage upgrade` **before** `dokstage init`.
