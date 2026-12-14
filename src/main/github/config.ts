// GitHub OAuth App used for sign-in (Device Flow). See docs/GITHUB_OAUTH.md.
// A client ID is public: it is safe to commit. Device Flow needs no client secret.
// For local testing you can instead set the GITDESK_GITHUB_CLIENT_ID environment variable.
export const GITHUB_CLIENT_ID = ''

// repo: push/pull private repos · workflow: push changes to .github/workflows
// read:org: list organization repos · user:email: read the primary email for commits
export const GITHUB_SCOPES = 'repo workflow read:org user:email'
