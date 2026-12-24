# GitHub sign-in setup

DiffStation signs in with GitHub's **OAuth Device Flow**. The app shows a short code, the user enters it at github.com/login/device, and DiffStation receives a token. Device Flow needs **no client secret**, so nothing private ships inside the app.

## 1. Register an OAuth App (once, by the maintainer)

Register the app under an **organization**, not a personal account. GitHub's sign-in page names the app's owner: an app owned by a person reads "DiffStation by *their name*" with the button "Authorize *their-login*". Users can take that to mean they're giving access to that person. Under an organization, the page names the organization instead.

1. Go to GitHub → **Org settings → Developer settings → OAuth Apps → New OAuth App**. If you need an organization first, the Free plan is enough.
2. Fill in:
   - **Application name:** DiffStation (users see this name on the consent screen)
   - **Homepage URL:** your project's repository URL
   - **Authorization callback URL:** `http://127.0.0.1/callback`. GitHub requires a value, but Device Flow never uses it.
3. Create the app, then tick **Enable Device Flow** and save.
4. Copy the **Client ID**. Do *not* generate a client secret; the app doesn't need one.
5. Upload the logo and write a short description. Both appear on the consent screen.

**Already registered under a personal account?** Move it: **Settings → Developer settings → OAuth Apps → DiffStation → Advanced → Transfer ownership**, then enter the organization's name. The Client ID stays the same, so builds you have already shipped keep working and users stay signed in.

## 2. Configure the app

The client ID is not kept in the source code. It goes into the app at build time, from the `MAIN_VITE_GITHUB_CLIENT_ID` variable. That way a fork doesn't sign its users in as this project's app: it registers its own OAuth App (step 1) and uses its own ID.

A client ID isn't secret: it is inside every app that's built with it. Device Flow needs no client secret, so there's nothing private to keep.

**Releases and CI builds.** Store the ID as a repository variable named `DIFFSTATION_GITHUB_CLIENT_ID`. On GitHub: **Settings → Secrets and variables → Actions → Variables → New repository variable**. Or from a terminal:

```bash
gh variable set DIFFSTATION_GITHUB_CLIENT_ID --body Ov23li…
```

The `build` and `release` workflows pass it to `npm run build`.

**On your computer.** Put it in `.env.local` in the project folder. Git ignores `.env*` files, and electron-vite reads this one when it builds:

```bash
MAIN_VITE_GITHUB_CLIENT_ID=Ov23li…
```

`npm run dev`, `npm run build` and `npm run dist:*` then include it. For the browser preview (`npm run web`), or to try another ID without rebuilding, set `DIFFSTATION_GITHUB_CLIENT_ID` when you start it; that takes precedence:

```bash
DIFFSTATION_GITHUB_CLIENT_ID=Ov23li… npm run dev
```

Without an ID, "Sign in to GitHub" says that sign-in isn't set up in this build.

## How it works

| Step | Where |
|---|---|
| Request a device code, then poll for the token | `src/main/github/auth.ts` (main process only) |
| Token storage | Encrypted with Electron `safeStorage` (Windows DPAPI, macOS Keychain, Linux libsecret/kwallet) in `github-account.json` in the app's data folder. If the OS has no secure storage, the token is kept in memory only. |
| Git authentication | The token is given to Git through `GIT_CONFIG_*` environment variables (`src/main/git/credentials.ts`) as `http.https://github.com/.extraheader`. It is sent only to `https://github.com/`, never written to `.git/config`, and never on a command line. |
| Renderer | Never sees the token. It only gets the account's login, name and avatar. |

Scopes requested: `repo workflow read:org user:email`.

## Signing out

**Sign out** deletes the stored token from this computer. To revoke the token on GitHub as well, the user goes to **Settings → Applications → Authorized OAuth Apps → DiffStation → Revoke**.

## GitHub Enterprise Server

A GitHub Enterprise Server has its own accounts, so the github.com OAuth App can't sign in to it. Users sign in under **Settings → Accounts → GitHub Enterprise Server** with:

- the server's address (`github.example.com`, `https://github.example.com`, or with a port). Only `https://` is accepted, because the token goes with every request;
- a **personal access token** with the `repo`, `workflow` and `read:org` scopes. The form links to `https://<server>/settings/tokens/new` with those scopes filled in.

DiffStation checks the token against `https://<server>/api/v3/user` before saving it. It stores the token the same way as the github.com token, in `github-enterprise-account.json`, and Git gets it only for `https://<server>/`. One Enterprise server can be signed in at a time, next to the github.com account.

To try it in the browser preview without a server, point the preview at a test double:

```bash
DIFFSTATION_GHE_SERVER=github.example.com DIFFSTATION_GHE_TOKEN=<token> DIFFSTATION_GHE_API_URL=http://127.0.0.1:<port> npm run web
```

`DIFFSTATION_GHE_API_URL` also works for `npm run dev`, but an installed app ignores it. Without it the API address is `https://<server>/api/v3`.

For GitLab, Gitea / Forgejo and Bitbucket, see [OTHER_HOSTS.md](OTHER_HOSTS.md).
