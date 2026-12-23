# GitLab, Gitea / Forgejo and Bitbucket

Besides GitHub (see [GITHUB_OAUTH.md](GITHUB_OAUTH.md)), DiffStation works with repositories on:

| Service | Hosts | Called in the app |
|---|---|---|
| GitLab | gitlab.com, and self-managed servers | merge requests (`!12`) |
| Gitea and Forgejo | codeberg.org, gitea.com, and self-hosted servers | pull requests (`#12`) |
| Bitbucket Cloud | bitbucket.org | pull requests (`#12`) |

Bitbucket Data Center (self-hosted Bitbucket) has a different API and isn't supported.

## What works

For a repository whose `upstream` or `origin` remote is on one of these hosts, once you're signed in:

- **Merge / pull requests**: the open and closed lists, details with CI results, check out (a branch of a repository you have a remote for is tracked; a fork's is fetched into `pr/<n>`), and create one for the current branch (pushing it first if needed, optionally as a draft).
  - CI results come from GitLab commit statuses (pipeline jobs; the latest run of each job), Gitea commit statuses (Gitea Actions, Woodpecker…), and Bitbucket build statuses (Pipelines and others).
  - GitLab and Gitea don't report line counts in their summaries, so the detail shows only what the host reports.
- **Issues**: the list, details with comments, `#` suggestions in the commit message, "Fix in a commit", and a branch named after an issue.
  - Bitbucket issues have a kind (bug, task…) instead of labels; the kind is shown as a label.
- **Clone**: the clone dialog's list includes the account's repositories.
- **Publish** a local repository: **Publish to** lists github.com and every server you're signed in to, leaving out the ones the repository already has a remote on.
  - GitLab: under you or a group you can create projects in (Developer and up), private or public.
  - Gitea: under you or one of your organizations.
  - Bitbucket: in one of your workspaces. The repository's slug is its name in lower case.
  - The new remote is `origin`, or, when `origin` is taken, named after the service (`gitlab`, `gitea`, `bitbucket`, `github`). The current branch is pushed.
- **Fork** origin into your account (or a group, organization or workspace): origin becomes the fork, the original becomes `upstream`, and pushes go to the fork. GitLab copies a fork in the background, so DiffStation retries the first fetch for a few seconds; if it isn't ready yet, Fetch later.
- **HTTPS sign-in for Git**: fetch, pull and push use the token, like a GitHub sign-in.

## Signing in

**Settings → Accounts → GitLab, Gitea and Bitbucket → Add an account…** One account per server; signing in again to the same server replaces it.

| Service | Fields | Token |
|---|---|---|
| GitLab | server address (default `gitlab.com`), personal access token | scopes `api`, `read_user`, `write_repository`. The form links to the server's token page with these filled in. |
| Gitea / Forgejo | server address (default `codeberg.org`), access token | permissions `read:user`, and read and write on `repository` and `issue`. Created under **Settings → Applications**. |
| Bitbucket Cloud | Atlassian account email, API token | scopes `read:user:bitbucket`, `read:repository:bitbucket`, `write:repository:bitbucket`, `read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`, `read:issue:bitbucket`. Created at id.atlassian.com → Security → API tokens. |

Only `https://` server addresses are accepted, because the token goes with every request. A server under a path (`https://example.com/gitlab`) isn't supported.

DiffStation checks the token with the server (`/api/v4/user`, `/api/v1/user` or `https://api.bitbucket.org/2.0/user`) before saving it.

## How it works

| Part | Where |
|---|---|
| The provider interface, one per service | `src/main/hosting/provider.ts`, with `github.ts`, `gitlab.ts`, `gitea.ts`, `bitbucket.ts` |
| What is the same everywhere (local branch, check out, suggested title, issue lookup) | `src/main/hosting/pulls.ts`, `src/main/hosting/issues.ts` |
| Which host a remote is on | `src/main/hosting/hosts.ts`. The public hosts are always recognized; a company's server once you sign in to it. GitLab remotes may have subgroups (`group/sub/project`). |
| Token storage | `src/main/hosting/store.ts`: encrypted with Electron `safeStorage` in `host-accounts.json` in the app's data folder, like the GitHub token. Without secure storage, tokens are kept in memory only. |
| Git authentication | `src/main/git/credentials.ts`: each token goes to Git as `http.https://<host>/.extraheader` (Basic, with the account's user name) through `GIT_CONFIG_*` environment variables. It is sent only to that host, never written to `.git/config`, and never on a command line. |
| API calls | `Authorization: Bearer <token>` (GitLab), `token <token>` (Gitea), Basic `email:token` (Bitbucket). Page links from the server are followed only within the same API address. |

**Sign out** deletes the token from this computer. To revoke it on the server, delete it on the token page you created it on.

## Testing without a server

`DIFFSTATION_HOST_API_URL` sends the API calls of every GitLab, Gitea and Bitbucket account to another address (instead of `https://<host>`), for a test double that serves `/api/v4`, `/api/v1` and `/2.0`:

```bash
DIFFSTATION_HOST_API_URL=http://127.0.0.1:<port> npm run web
```

It also works for `npm run dev`, but an installed app ignores it. In the browser preview, accounts are signed in from Settings and kept in memory only.
