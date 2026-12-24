# Roadmap

Goal: everyday simplicity together with the power features of advanced Git clients, as free, open-source software.

> We write our own code and design our own look. Do not copy another product's UI assets, icons or names, and do not use proprietary packages.

## Phase 1: Core (everyday essentials)
- [x] Add / clone / create repositories
- [x] Status, stage/unstage files, discard, commit, amend
- [x] Diff viewer
- [x] History with commit graph
- [x] Branches: list, checkout, create; fetch / pull / push
- [x] File watcher (`@parcel/watcher`) instead of refresh-on-focus
- [x] Clone progress bar with cancel (`git clone --progress`)
- [x] Fetch / pull / push progress in the toolbar
- [x] Force push with lease (▾ next to Push): lists the remote commits it removes; refused if anyone pushed since your fetch
- [x] Merge a branch into the current one (sidebar menu: right-click or ⋯)
- [x] Branch rename / delete (local and on the remote; warns about unique commits; Undo for local deletes)
- [x] Rebase the current branch onto a branch (preview, autostash, skip / continue / abort, Undo)
- [x] Branch compare
- [x] Settings (Ctrl+,): Git name/email (global and per repository), default clone folder, theme (system / dark / light), GitHub account
- [x] **GitHub sign-in** (OAuth device flow, token stored with Electron `safeStorage`); HTTPS fetch/pull/push/clone to github.com use it automatically
- [x] Clone dialog: pick from your GitHub repositories (filter, private/fork/archived tags) or paste a URL
- [x] Git name / email setup: prompted when missing or when Git refuses; global or per-repo; GitHub email / no-reply suggestions
- [x] GitHub Enterprise Server (custom host): sign in with the server address and a personal access token (Settings → Accounts), alongside a github.com account; its remotes get pull requests, publish, fork, the clone list and HTTPS auth

## Phase 2: Power staging
- [x] Stage / unstage / discard **individual hunks and lines** (partial patch + `git apply`)
- [x] Keyboard line selection in the diff (Shift+arrows, Ctrl+click for more), drag to select
- [x] Monaco-based diff: inline and side by side (aligned, scrolling together), syntax highlighting for ~80 languages (from the whole file, so a hunk starting inside a comment is still right), changed words marked within lines, unchanged lines between hunks can be shown (or the whole file), line and hunk staging in both layouts, N / P to move between hunks, Find (Ctrl+F), go to file, only visible lines rendered
- [x] Stash: save (optionally with untracked files, or staged changes only), list, view, apply, pop, drop
- [x] Cherry-pick and revert from History (context menu and buttons; conflicts go to the merge editor)
- [x] Reset (soft / mixed / hard) from History, with a preview of what it changes and Undo
- [x] Blame and file history (Files tab: follows renames, "blame before this commit", opens from Changes, History and diff headers)
- [x] Undo / redo (Ctrl+Z, Ctrl+Shift+Z / Ctrl+Y, toolbar ↶ ↷): commits, amends, merges, pulls, cherry-picks, reverts, resets, rebases, history edits, branch switches, branch create / rename / delete, tags; refused (nothing changed) if the repository moved since

## Phase 3: Graph and merge (power features)
- [x] Virtualized graph for 100k+ commits: only visible rows rendered, layout checkpoints every 256 rows, history loaded in growing pages as you scroll (up to 300,000), unchanged history not reloaded on refresh, ↑ ↓ / Page / Home / End keys
- [x] Graph context menu: check out (branch or detached), branch here, tag here (push / delete with Undo), merge, rebase onto, cherry-pick, revert, reset
- [x] **Drag and drop a branch onto another** (sidebar rows, History labels and commit rows): merge, rebase, fast-forward without checking out (undoable), switch-then-merge / rebase, compare
- [x] Search commits on all branches (message, author, commit ID, file path; Ctrl+F; "Show in graph")
- [x] **3-way merge editor**: per-conflict accept current / incoming / both / edit; side pick for binary + modify/delete; abort / continue merge, rebase, cherry-pick, revert
- [x] Merge editor on Monaco: current and incoming versions above an editable result (the whole file, with conflict markers), syntax highlighting, accept buttons per conflict, undo, F7 / Shift+F7, Ctrl+S; work in progress is kept when switching files
- [x] **Interactive rebase** editor (reorder by drag or Alt+↑/↓, reword, squash with a combined message, fixup, drop; P/R/S/F/D keys; pushed-commit warning; Undo)
- [x] Compare any two commits or branches

## Phase 4: GitHub and other hosts
- [x] Pull requests: list (open / closed), details with CI checks, check out (own branches and forks), create (push first if needed, draft)
- [x] Issues list (open / closed, filter by title, number, label or person; details with labels, assignees and comments) and linking commits to issues: `#` in the commit message suggests open issues, “Fix in a commit” adds `Fixes #n`, a branch named after an issue, and History shows the issues a commit refers to
- [x] Publish a local repository to GitHub (you or an organization, private by default; Push becomes Publish without a remote) and fork on GitHub (origin → your fork, the original → upstream, pushes go to the fork)
- [x] Provider interface → GitLab (merge requests, pipelines as checks, subgroups), Gitea / Forgejo (Codeberg), Bitbucket Cloud: token sign-in per server, pull / merge requests (list, details with CI, check out, create), issues, clone list, HTTPS sign-in for Git (see docs/OTHER_HOSTS.md)
- [x] Publish and fork on GitLab (into you or a group), Gitea (you or an organization) and Bitbucket (a workspace); Publish lists every signed-in host the repository isn't on yet
- [x] Several remotes: add (a URL or one of your repositories on a signed-in host, checked first), edit (push URL, tags, branches), remove; fetch, pull from or push to one, several or all; change what a branch tracks; a push remote for every branch (fork workflow)
- [x] Any other Git server: a user name and password or token per server, folder or repository, used for HTTPS without prompts
- [x] SSH keys: create ed25519 keys, add existing ones, copy the public key; DiffStation's own known-hosts file, `~/.ssh` never written

## Phase 5: Files that aren't text
- [x] Image diffs (PNG, JPEG, GIF, WebP, AVIF, SVG, BMP, ICO): side by side or swipe, zoomed together; Git LFS pointers recognised
- [x] PDF diffs: page next to page, changed, added and removed pages marked, drawn as they scroll into view (pdf.js)
- [x] DXF drawing diffs: side by side, swipe or overlay, with a list of the entities that changed (dxf-viewer)
- [x] draw.io diagram diffs: changed shapes and connectors outlined and listed, page by page (maxGraph)
- [x] KiCad schematic and board diffs, drawn by the user's own kicad-cli, layer by layer
- [x] EasyEDA Standard and Pro schematic and board diffs, drawn by DiffStation; unpacked Pro projects read their symbols and footprints from the same commit
- [x] Altium schematic and board diffs (.SchDoc, .PcbDoc, ASCII and binary), drawn by DiffStation with altiumts
- [x] 3D model diffs (STEP, IGES, BREP): side by side, swipe or overlay in 3D, parts added, removed, changed or moved (OpenCASCADE via occt-import-js, three.js)
- [x] Diff images on GitHub pull requests: a workflow posts overlay pictures of the drawings and models a pull request changes (actions/diff-images)
- [x] Binary conflicts resolved by picking a side after seeing both pictures
- [ ] DWG drawings

## Phase 6: Polish & distribution
- [x] Final name: DiffStation (grown from [Omar Faruk](https://github.com/omar-faruk)'s suggestion, DiffDesk), with no "Git" in it, as Git's trademark policy asks
- [x] Patches: save commits, a branch, uncommitted changes or any two files as a `.patch`; apply one (`git am` or files only, optional 3-way)
- [x] Changelogs from History, grouped by Conventional Commit type, in Markdown or plain text
- [x] Command palette (Ctrl+Shift+P, Ctrl+K or F1: fuzzy search over views, Git actions, branches, repositories, open issues, theme; recently used first) and keyboard shortcuts (Ctrl+1…7 views, Ctrl+Shift+N new branch, F5 refresh, Ctrl+/ shortcut list)
- [x] Light theme (and following the system setting)
- [x] High-contrast dark and light themes; "System" switches to them when Windows contrast themes (forced colors) or prefers-contrast is on
- [ ] i18n: translatable UI strings, language setting, right-to-left layout
- [x] Auto-update (electron-updater + GitHub Releases): Windows installer and Linux AppImage; background download, "Restart to update"; release workflow on version tags (see docs/RELEASING.md)
- [ ] Code signing (SignPath.io for OSS) to avoid SmartScreen warnings
- [x] Windows extras: "Open in DiffStation" in File Explorer's right-click menu (installer + Settings → Windows), taskbar jump list (recent repositories, Clone / Add tasks), one DiffStation at a time (`DiffStation <folder>` hands the folder to the running one), `core.longpaths` for every Git command
- [ ] Workspaces (groups of repos), worktrees, submodules, LFS
- [x] Built-in terminal (xterm.js + node-pty, ready-built for every OS, like VS Code): docked panel (Ctrl+`), tabs, opens in the repository's folder, shell choice in Settings (PowerShell, Command Prompt, Git Bash; bash/zsh/fish), follows the theme, DiffStation's Git on PATH when none is installed
