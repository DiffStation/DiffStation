<p align="center"><img src="build/icon.svg" width="128" height="128" alt="DiffStation logo"></p>

<h1 align="center">DiffStation</h1>

An open-source desktop Git client for Windows, macOS and Linux. The everyday flow is simple, and the power features are those of a full Git GUI: a commit graph, line-level staging, a 3-way merge editor and interactive rebase.

Built with Electron, React, TypeScript and [dugite](https://github.com/desktop/dugite). dugite bundles its own Git, so users don't need Git installed.

## Status

**Early releases (v0.1).** It works today, and changes quickly between releases:

- Add, clone and create repositories, with a repository switcher
- Changes view: unstaged and staged lists, stage/unstage per file or all, discard (new files go to the Recycle Bin or Trash)
- Diff viewer built on Monaco: inline or side by side, syntax highlighting, stage or discard single lines and hunks
- Commit, and amend the last commit
- History with a **commit graph** (all branches), ref badges and a commit diff
- Local and remote branches: double-click to check out; create, rename and delete; merge or rebase one onto another (also by dragging one branch onto another); compare two branches or commits
- **History tools**: search commits on every branch, cherry-pick, revert, reset (with a preview), tags, and an **interactive rebase** editor (reorder, reword, squash, fixup, drop)
- **Undo and redo** (Ctrl+Z, Ctrl+Shift+Z) for commits, merges, rebases, resets, branch and tag changes; refused, with nothing changed, if the repository moved since
- **Stashes**: save (with untracked files, or staged changes only), view, apply, pop, drop
- **Blame and file history** (Files): follows renames, and opens from Changes, History and the diff
- Fetch, pull and push (sets the upstream on the first push)
- **Sign in to GitHub** (Device Flow). Private repos then work over HTTPS with no extra setup. See [docs/GITHUB_OAUTH.md](docs/GITHUB_OAUTH.md) for the one-time OAuth App registration.
- **Updates itself** from GitHub Releases (Windows installer and Linux AppImage; the macOS build is downloaded from the release page); see [docs/RELEASING.md](docs/RELEASING.md)
- **Publish** a local repository to GitHub, or **fork** the one you cloned to push your work to your own copy
- **Remotes**: every remote is listed in the sidebar, fetched or not; add one with + (a URL, or one of your repositories on a host you're signed in to), and right-click one to fetch it, push to it, edit it or remove it. Adding checks that the address answers first, and can set a separate push URL, which tags to fetch and which branches. The ▾ next to Fetch, Pull and Push fetches one remote, pulls any remote branch once, or pushes to one remote, several or all of them (one that refuses doesn't stop the others). Change what a branch tracks (right-click it → Track remote branch…), and choose a remote that Push uses for every branch, as for a fork: pull from the original, push to your copy (repository menu → Remotes…).
- **Pull requests**: the open and closed lists, details with CI checks, check out (also from forks), and create one for the current branch (pushing it first if needed, optionally as a draft)
- **Issues**: browse the repository's issues; type `#` in the commit message to link one, or start a branch from it. History shows the issues each commit refers to.
- **GitHub Enterprise Server**: sign in with your server's address and a personal access token (Settings → Accounts). Its repositories get the same pull requests, publishing, forking, clone list and HTTPS sign-in as github.com.
- **GitLab, Gitea / Forgejo and Bitbucket Cloud**: sign in with an access token (Settings → Accounts). Merge and pull requests, issues, publishing, forking, the clone list and HTTPS sign-in work there too, on gitlab.com, Codeberg, bitbucket.org or a company's own GitLab or Gitea server. See [docs/OTHER_HOSTS.md](docs/OTHER_HOSTS.md).
- **Image diffs**: a changed image (PNG, JPEG, GIF, WebP, AVIF, SVG, BMP, ICO) shows its version before and after instead of "Binary files differ", in Changes, History, Files, Compare and Stashes. Side by side or with a swipe handle, zoomed and moved together (wheel, + / −, Fit, 100%, drag), on a checkerboard, light or dark background, with each version's size. SVGs switch between the picture and the text diff. Images over 20 MB load when asked; Git LFS pointers say so.
- **PDF diffs**: every page of a changed PDF before and after, in one scrolling list with page N next to page N: side by side or with a swipe handle, zoomed together (Ctrl + wheel, + / −, Fit width, 100%, drag). Pages whose text changed, and pages added or removed, are marked, with ↑ / ↓ to jump between them. Pages are drawn as they scroll into view, so long PDFs stay quick. Drawn with [pdf.js](https://mozilla.github.io/pdf.js/) (Apache 2.0), loaded only when a PDF is shown; JavaScript inside PDFs never runs.
- **Conflicts**: a 3-way merge editor for merges, rebases, cherry-picks and reverts: the current and incoming versions side by side and an editable result, with buttons per conflict (current, incoming, both). Conflicts are split finer than Git splits them: lines only one side changed are taken from it (and marked), so only lines both sides changed are left to decide. Files that can't be merged line by line (binary files, a file one side deleted) are resolved by picking a side, after seeing both pictures for images, PDFs, drawings, KiCad and EasyEDA files, what the other side changed for a deleted file, or each version's size.
- **DXF drawing diffs**: a changed `.dxf` drawing before and after, side by side, with a swipe handle, or as an overlay (red only before, green only after, the rest dimmed), moved and zoomed together (wheel, + / −, Fit, drag), on a dark or light background. Both versions line up in the drawing's own coordinates. Beside the drawing, a list of what changed, entity by entity: added, removed, changed (moved, reshaped, edited text, a block whose contents changed) and restyled (another layer, color or line type), plus changed layers; pick one to zoom to it. Entities match by their geometry, so a file saved again with new handles shows no changes. The text diff is one click away (Text). 2D drawings; drawn with [dxf-viewer](https://github.com/vagran/dxf-viewer) (MPL-2.0) on WebGL, loaded only when a drawing is shown. DWG files aren't shown as drawings yet.
- **draw.io diagram diffs**: a changed `.drawio` diagram (diagrams.net) before and after, side by side or with a swipe handle, moved and zoomed together, one page at a time (the page list says which pages changed). Shapes and connectors that were added, removed or changed are outlined in green, red and amber, and listed beside the diagram with what changed (text, position or size, colors, connections); pick one to zoom to it. Compressed and uncompressed files both work. Nothing in a diagram can run or load anything: labels keep only their formatting, and pictures show only when they are inside the file. Drawn with [maxGraph](https://github.com/maxGraph/maxGraph) (Apache 2.0), loaded only when a diagram is shown; shapes from draw.io's extra libraries are drawn as plain boxes.
- **KiCad schematic and board diffs**: a changed `.kicad_sch`, `.kicad_pcb` or KiCad 4–5 `.sch` before and after, drawn by DiffStation itself with the reader and painters of [KiCanvas](https://github.com/theacodes/kicanvas) (MIT), so KiCad isn't needed (an old `.sch` gets its symbols from the project's cache library in the same commit), side by side or with a swipe, moved and zoomed together. Boards show one picture per layer: switch layers on and off at once, and layers that changed are marked (show only those with **Changed**). The text diff is one click away (Text). A schematic is drawn from that one file, so a sub-sheet of a hierarchy may show references as `R?`.
- **EasyEDA schematic and board diffs**: EasyEDA Standard documents (`.json`, recognised by what they hold) and EasyEDA Pro projects (`.epro`) or loose Pro files (`.esch`, `.epcb`, `.esym`, `.efoo`), drawn by DiffStation itself, so EasyEDA isn't needed. A sheet or board from an unpacked Pro project (with `project.json`, `SYMBOL/` and `FOOTPRINT/` beside it) is drawn with its parts' symbols and footprints, read from the project as it stood in the same commit. The same comparison as KiCad files (side by side, swipe, overlay, layer switches), plus a picker for the sheets and boards in a file (those that changed, were added or were removed are marked) and a list of the parts that were added, removed, changed (value, footprint) or moved: pick one to zoom to it. DiffStation draws a Pro pour's area as a dashed outline (Pro keeps the poured copper outside the board's file), and leaves out images and 3D models.
- **Altium schematic and board diffs**: a changed `.SchDoc` or `.PcbDoc`, ASCII or binary, drawn by DiffStation with [altiumts](https://github.com/tscircuit/altiumts) (MIT), so Altium Designer isn't needed. The same comparison as EasyEDA files: side by side, swipe or overlay, a switch for every layer (with the board's own layer names), and a list of the parts that were added, removed, changed (comment, footprint) or moved. Circuit Studio boards (`.CSPcbDoc`) are drawn the same way. A big board takes a few seconds per version (about 4–5 s for a 9 MB four-layer board), almost all of it altiumts drawing the layers. altiumts is young: an unusual board can come out with something missing, and libraries (`.SchLib`, `.PcbLib`) aren't drawn.
- **3D model diffs (STEP, IGES, BREP)**: a changed `.stp`/`.step`, `.igs`/`.iges` or `.brep` model before and after in 3D, read by [OpenCASCADE](https://dev.opencascade.org/) through [occt-import-js](https://github.com/kovacsv/occt-import-js) (LGPL-2.1) and drawn with [three.js](https://threejs.org/) (MIT), loaded only when a model is shown. Side by side, with a swipe handle, or as an overlay (red only before, green only after, the rest grey), turned, moved and zoomed together. Parts are matched by name and listed when they were added, removed, changed (shape) or moved; **Tint changes** colours them in the model, and picking one flies to it. A big STEP assembly (4 MB or more, such as a board with its parts) is split into pieces read at the same time, so it opens in seconds; models up to 64 MB load without asking. The text diff of a STEP file is one click away. Needs the graphics card (WebGL).
- **Any other Git server**: add its address with your user name and a password or token (Settings → Accounts → Add an account or server → Other Git server). Git then clones, fetches, pulls and pushes there over HTTPS without asking. The address can be a whole server, a folder or one repository.
- **SSH keys**: create an ed25519 key, add a key you already have, and copy the public key to paste into your server (Settings → Accounts → SSH keys). Git then signs in to `git@…` addresses with no password. Keys DiffStation creates are kept in its own data folder and deleted with their files when you delete them there; your keys in `~/.ssh` keep working too. DiffStation never writes to `~/.ssh`: servers it connects to are remembered in its own known-hosts file. If you set your own SSH command (`core.sshCommand`), DiffStation leaves SSH to it.
- **Terminal**: a built-in terminal under the views (Ctrl+` or the Terminal button), in tabs, opened in the repository's folder. Pick the shell in Settings → Terminal.
- **Windows**: right-click a folder in File Explorer → "Open in DiffStation" (on Windows 11 under "Show more options"; switch it in Settings → Windows), recent repositories in the taskbar jump list, and `DiffStation.exe <folder>` from a terminal. Paths longer than 260 characters work.
- **Patches**: save a commit, a branch's commits (Compare), your uncommitted changes or the difference between any two files as a `.patch` file, or copy it. Apply one from the repository menu or by dropping it on the window: DiffStation shows its commits and files and whether it applies, then makes the commits (`git am`, keeping authors and messages) or only changes the files, with an optional 3-way merge.
- **Changelogs**: release notes from History (Changelog…, or right-click a commit → Changelog since this commit). By default the commits since the newest tag; any branch, tag or commit works as start and end. Messages written as `feat: …` or `fix(usb): …` are grouped into Features, Bug fixes and so on, with breaking changes first. Markdown or plain text, with commit IDs (short or the full hash, linked to the hosted repository), authors, their emails and dates if you like; copy it, download it to your Downloads folder, or save it anywhere.
- **Large repositories**: History loads in pages as you scroll and, when branches move, fetches only what changed; a commit lists its files at once and loads each file's diff when opened; long file lists draw only the rows on screen. In a large repository without a commit-graph, DiffStation writes one (as `git gc` would) the first time History is slow, so it opens in about a second after that. Each History row shows the commit's date both ways (3 days ago · 2026-12-19 14:05). Rest the pointer on a commit to read its whole message, with the author's email and the full commit ID.
- **Command palette** (Ctrl+Shift+P, Ctrl+K or F1): every view, Git action, branch, repository and open issue, by fuzzy search; Ctrl+/ lists the keyboard shortcuts
- **Themes**: dark, light, and high-contrast dark and light (Settings → Appearance, or the command palette). "System" follows the operating system's light or dark setting, and switches to high contrast when Windows' contrast themes or the system's increased-contrast setting is on.

See [docs/ROADMAP.md](docs/ROADMAP.md) for what comes next.

## Install

Download DiffStation for Windows, macOS or Linux from the [releases page](https://github.com/DiffStation/DiffStation/releases/latest).

### Linux

DiffStation for Linux is an AppImage: make it executable and run it.

```bash
chmod +x DiffStation-*.AppImage
./DiffStation-*.AppImage
```

AppImages need FUSE 2. If it doesn't start and says `error loading libfuse.so.2` (Ubuntu 22.04 and later ship without it), install it:

```bash
sudo apt install libfuse2t64   # Ubuntu 24.04 and later
sudo apt install libfuse2      # Ubuntu 22.04
```

Install only that package: the older `fuse` package can remove parts of Ubuntu's desktop. To run DiffStation without installing anything, start it with `--appimage-extract-and-run` instead. It then unpacks itself on every start, so it opens a few seconds slower.

On its first start, DiffStation adds itself to your app menu (`~/.local/share/applications`), so the dock shows its icon and you can pin it.

## Develop

Requirements: **Node.js 22+**. You don't need Git installed to run the app, but you need it to work on this repository.

```bash
npm install        # also downloads Electron and dugite's bundled Git; the terminal's
                   # native module comes ready-built (no compiler needed on any OS)
npm run dev        # start the app with hot reload
npm run web        # the same UI in a browser at http://localhost:5199 (for quick UI work)
npm run typecheck
npm run build
```

### Build an installer

```bash
npm run dist:win     # run on Windows → dist/*.exe (NSIS installer + portable)
npm run dist:linux   # run on Linux   → dist/*.AppImage
npm run dist:mac     # run on a Mac   → dist/*.dmg and *.zip for that Mac's CPU
```

dugite downloads the Git build for the OS it is installed on, so **build each platform on that platform**. CI does this for Windows, Linux and both kinds of Mac: every push to `main` checks the Linux build, a hand-started `build` run leaves every platform's packages as downloadable artifacts, and a version tag makes a draft release. See [docs/RELEASING.md](docs/RELEASING.md).

## Project layout

```
src/
  shared/api.ts        Typed contract between UI and main process
  main/                Electron main process
    git/exec.ts        Runs Git (dugite) + per-repo command queue
    git/commands.ts    status, diff, stage, commit, log, branches, fetch/pull/push…
    git/parse.ts       Parsers for porcelain v2 / log / for-each-ref output
    git/patch.ts       Make patches (format-patch / diff) and apply them (am / apply)
    git/credentials.ts Each account's token for Git, for its own server only
    git/servers.ts     Plain Git server sign-ins (no API: a user name and password)
    git/sshKeys.ts     SSH keys: list, create, and give to Git
    github/auth.ts     GitHub Device Flow sign-in, Enterprise token sign-in, token storage
    github/hosts.ts    github.com and the Enterprise host: remote URL parsing, API addresses
    hosting/provider.ts  What DiffStation needs from a host; github.ts, gitlab.ts, gitea.ts, bitbucket.ts implement it
    hosting/pulls.ts   Pull / merge requests on any host: list, details, check out, create
    hosting/issues.ts  Issues on any host: list and details with comments
    hosting/publish.ts Remotes, publishing a repository and forking, on any host
    hosting/store.ts   GitLab, Gitea and Bitbucket accounts and their token storage
    hosting/serverStore.ts Plain Git server sign-ins and their password storage
    git/images.ts      A file's version for the picture viewers (images, PDFs, drawings)
    kicad.ts           KiCad files drawn by DiffStation, one SVG per layer
    kicanvas/          KiCanvas's reader and painters (MIT), copied from upstream with a few changes
    easyeda/           EasyEDA Standard and Pro files, drawn by DiffStation (zip reader, shapes to SVG)
    altium/            Altium .SchDoc and .PcbDoc files (and Circuit Studio .CSPcbDoc), drawn with altiumts
    terminal/          Built-in terminal (node-pty)
    repos.ts           Saved repository list
    updater.ts         App updates (electron-updater, GitHub Releases)
    ipc.ts             IPC handlers (dialogs, validation, queueing)
  preload/index.ts     Exposes window.api (contextIsolation + sandbox)
  renderer/            React UI
    src/store.ts       App state (zustand)
    src/graph.ts       Commit-graph lane layout
    src/components/    Toolbar, Sidebar, ChangesView, HistoryView, DiffView…
  web/server.ts        Browser preview: the same main-process code behind a local HTTP server
```

### Security model

- The renderer is sandboxed (`contextIsolation`, `sandbox`, no Node). It can only call the methods in `src/shared/api.ts`.
- The renderer refers to repositories by id. The main process acts only on repositories the user added.
- Git runs with `GIT_TERMINAL_PROMPT=0` and `GIT_LITERAL_PATHSPECS=1`, and paths are passed on stdin, never interpreted as options.

To report a security problem, see [SECURITY.md](SECURITY.md).

## Contributing

Issues and pull requests are welcome. Please open an issue before starting a large feature, and run `npm run typecheck` and `npm run build` before sending a pull request.

DiffStation's code and look are its own. Please don't copy code, icons, images or text from other Git clients unless their license allows it, and say where anything borrowed comes from.

## Credits

Thanks to [Omar Faruk](https://github.com/omar-faruk), whose suggestion of the name DiffDesk led to DiffStation.

Thanks to [Thea Flowers](https://github.com/theacodes) and the contributors of [KiCanvas](https://github.com/theacodes/kicanvas) (MIT), whose reader and painters draw KiCad schematics and boards in DiffStation.

Thanks to [tscircuit](https://github.com/tscircuit) and the contributors of [altiumts](https://github.com/tscircuit/altiumts) (MIT), whose parser and SVG renderer let DiffStation show Altium schematics and boards.

## License

DiffStation is free software: you can redistribute it and/or modify it under the terms of the [GNU General Public License](LICENSE) as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

Copyright (C) 2026 Ahsan Habib

### Third-party software

DiffStation ships with Git (through dugite), which is licensed under the GNU GPL version 2; its source is at [git-scm.com](https://git-scm.com/). Other parts DiffStation uses and their licenses are listed in each package's `LICENSE` file under `node_modules`; the main ones are Electron, React, Monaco Editor, xterm.js, three.js and altiumts (MIT), KiCanvas (MIT; copied into `src/main/kicanvas` with its license, shipped in `licenses/kicanvas`, and with KiCad's Newstroke font, GPL-2.0-or-later), pdf.js and maxGraph (Apache 2.0), dxf-viewer (MPL-2.0), and OpenCASCADE with occt-import-js (LGPL-2.1, whose license texts the app ships in `licenses/occt-import-js`; its WebAssembly file stays separate, so it can be replaced).

### Trademarks

"Git" is a trademark of the Software Freedom Conservancy. GitHub, GitLab, Gitea, Forgejo, Bitbucket, KiCad, EasyEDA, Altium, draw.io and the other names of products and services used here are trademarks of their owners. They are named only to say what DiffStation works with; DiffStation isn't affiliated with or endorsed by any of them.
