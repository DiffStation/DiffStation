# Security

## Reporting a problem

Please report security problems privately, not in a public issue.

Use GitHub's private reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Only the maintainers see the report, and we can discuss and fix it there before anything is made public.

If that button isn't there, open an issue that says only that you have a security problem to report, with no details, and we will reply with a private way to send it.

Please include:

- the DiffStation version (Settings → About) and your operating system,
- what an attacker can do, and what they need first (for example, a repository they made that you clone or open),
- the steps to reproduce it, or a small repository or file that shows it.

We aim to reply within 7 days, and to tell you when a fix is released. If you would like credit in the release notes, say how to name you.

## Supported versions

Fixes go into the latest release. Please check that the problem is still there in it before reporting.

## What counts

DiffStation opens repositories, files and servers it doesn't control, so these are in scope:

- running code or commands, or reading or writing files outside the repository, when a repository, file, diff, branch name or server reply is crafted to do it,
- getting past the renderer's sandbox, or calling the main process in ways `src/shared/api.ts` doesn't allow,
- leaking a stored sign-in token, sending it to the wrong server, or writing it somewhere readable,
- an update that installs something other than DiffStation's own release.

Problems in Git itself, Electron or another dependency belong with that project, unless DiffStation uses it in a way that makes the problem worse.
