// GitHub OAuth App used for sign-in (Device Flow). See docs/GITHUB_OAUTH.md.
// The client ID is not kept in the source, so forks don't sign in as this project's app. It is
// put in at build time from MAIN_VITE_GITHUB_CLIENT_ID: in CI from the repository variable
// DIFFSTATION_GITHUB_CLIENT_ID, locally from a .env.local file. Device Flow needs no client secret.
// (import.meta.env is missing when this runs without Vite, as in the browser preview.)
export const GITHUB_CLIENT_ID: string = import.meta.env?.MAIN_VITE_GITHUB_CLIENT_ID?.trim() ?? ''

// repo: push/pull private repos · workflow: push changes to .github/workflows
// read:org: list organization repos · user:email: read the primary email for commits
export const GITHUB_SCOPES = 'repo workflow read:org user:email'
