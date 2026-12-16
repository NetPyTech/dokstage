import { defaultExec } from './exec.js';
import { repoRootProblem } from './git.js';

export { defaultExec };

// GitHub-hosted runner labels (ubuntu-latest, ubuntu-24.04, windows-latest, macos-14, ...) never match a self-hosted runner.
export const isGithubHostedLabel = (label) => /^(ubuntu-(slim|(latest|\d{2}\.\d{2})(-arm)?)|windows-(latest|\d{4}|11-arm)|macos-(latest|\d{2})(-(large|xlarge|intel))?)$/i.test(label);

export function createGh({ exec = defaultExec } = {}) {
  const must = (r, what) => {
    if (r.status !== 0) throw new Error(`${what} failed: ${String(r.stderr).trim().split('\n')[0]}`);
    return r;
  };
  const lines = (r) => String(r.stdout).split('\n').map((s) => s.trim()).filter(Boolean);
  // Pages are followed (--paginate). `what` null means optional: a 404 (e.g. org endpoints on a personal-account
  // repo) is normal and yields nothing; any other failure yields nothing but marks the list `partial`.
  const apiLines = (path, jq, what) => {
    const r = exec('gh', ['api', '--paginate', path, '--jq', jq]);
    if (r.status !== 0) {
      if (what) must(r, what);
      // 404 (no such org endpoint) and 422 (a personal-account repo has no org to list) both mean "nothing there"
      return Object.assign([], { partial: !/\b(404|422)\b/.test(String(r.stderr)) });
    }
    return Object.assign(lines(r), { partial: false });
  };
  return {
    assertReady(dir) {
      if (exec('gh', ['--version'], { cwd: dir }).status !== 0) throw new Error('GitHub CLI (gh) not found. Install it from https://cli.github.com');
      const auth = exec('gh', ['auth', 'status'], { cwd: dir });
      if (auth.status !== 0) {
        // `gh auth status` checks the token over the network: do not send people to re-login when the link was down
        if (/error connecting|could not resolve|timed? ?out|econn|network|githubstatus|no such host|name resolution|dial tcp|connection refused|unreachable/i.test(`${auth.stderr} ${auth.stdout}`)) throw new Error('Could not reach GitHub to check your login. Check your internet connection and try again');
        throw new Error('gh is not logged in. Run: gh auth login');
      }
      const inside = exec('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir });
      if (inside.status !== 0 || String(inside.stdout).trim() === 'false') throw new Error('Not inside a git work tree. Run: git init (or leave the .git folder)');
      const rootProblem = repoRootProblem(dir, exec);
      if (rootProblem) throw new Error(rootProblem);
      const remote = exec('git', ['remote', 'get-url', 'origin'], { cwd: dir });
      if (remote.status !== 0) throw new Error('No "origin" remote. Run: git remote add origin <github-url>');
      const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?\s*$/.exec(remote.stdout);
      if (!m) throw new Error(`origin is not a GitHub URL: ${remote.stdout.trim().replace(/\/\/[^/\s]*@/, '//')}`); // never print a token kept in the URL
      return { repo: `${m[1]}/${m[2]}` };
    },
    // Values go on stdin so they never appear in argv or process listings.
    setSecret(repo, name, value) {
      must(exec('gh', ['secret', 'set', name, '--repo', repo], { input: value }), `setting secret ${name}`);
    },
    // A secret that is already gone is fine.
    deleteSecret(repo, name) {
      const r = exec('gh', ['secret', 'delete', name, '--repo', repo]);
      if (r.status !== 0 && !/404|not found/i.test(r.stderr ?? '')) must(r, `deleting secret ${name}`);
    },
    setVariable(repo, name, value) {
      must(exec('gh', ['variable', 'set', name, '--repo', repo], { input: value }), `setting variable ${name}`);
    },
    deleteVariable(repo, name) {
      const r = exec('gh', ['variable', 'delete', name, '--repo', repo]);
      if (r.status !== 0 && !/404|not found/i.test(r.stderr ?? '')) must(r, `deleting variable ${name}`);
    },
    // Repo-level plus the org-level ones shared with this repo.
    listSecrets(repo) {
      const org = apiLines(`repos/${repo}/actions/organization-secrets?per_page=100`, '.secrets[].name', null);
      return Object.assign([...apiLines(`repos/${repo}/actions/secrets?per_page=100`, '.secrets[].name', 'listing secrets'), ...org], { partial: org.partial });
    },
    listVariables(repo) {
      const org = apiLines(`repos/${repo}/actions/organization-variables?per_page=100`, '.variables[].name', null);
      return Object.assign([...apiLines(`repos/${repo}/actions/variables?per_page=100`, '.variables[].name', 'listing variables'), ...org], { partial: org.partial });
    },
    // Current values of the repo-level variables in one call (for keeping them on a re-run); null if unreadable,
    // so a failed read is not mistaken for "nothing saved yet".
    // Through the API: older gh releases have no `gh variable list --json`.
    variableValues(repo) {
      try {
        return Object.fromEntries(apiLines(`repos/${repo}/actions/variables?per_page=100`, '.variables[] | {name, value} | tojson', 'reading variables').map((l) => {
          const v = JSON.parse(l);
          return [v.name, v.value];
        }));
      } catch {
        return null;
      }
    },
    // Repo-level first, then the org-level variables shared with the repo (`gh variable get --repo` cannot read those).
    getVariable(repo, name) {
      const r = exec('gh', ['variable', 'get', name, '--repo', repo]);
      if (r.status === 0) return r.stdout.trim();
      if (/^[A-Za-z0-9_]+$/.test(name)) {
        const org = apiLines(`repos/${repo}/actions/organization-variables?per_page=100`, `.variables[] | select(.name == "${name}") | .value`, null);
        if (org.length) return org[0];
      }
      return must(r, `reading variable ${name}`).stdout.trim();
    },
    // Repo runners plus org runners. `partial` is set when an org exists but its runners could not be read.
    listRunners(repo) {
      const shape = (x) => ({ id: x.id, name: x.name, status: x.status, labels: (x.labels ?? []).map((l) => l.name) });
      const parse = (rows) => rows.map((l) => shape(JSON.parse(l)));
      const runners = parse(apiLines(`repos/${repo}/actions/runners?per_page=100`, '.runners[] | tojson', 'listing runners'));
      const org = apiLines(`orgs/${repo.split('/')[0]}/actions/runners?per_page=100`, '.runners[] | tojson', null);
      for (const x of parse(org)) if (!runners.some((r) => r.id === x.id)) runners.push(x);
      return Object.assign(runners, { partial: org.partial });
    },
  };
}
