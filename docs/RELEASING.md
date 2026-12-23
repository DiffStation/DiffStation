# Releasing DiffStation

Releases are GitHub releases of this repository. Installed copies check them for updates.

## Make a release

1. Set `"version"` in `package.json` (for example `0.2.0`) and commit.
2. Tag the commit and push the tag:
   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```
3. The `release` workflow (`.github/workflows/release.yml`) first makes one **draft** release for the tag. Then it builds on Windows, Linux and macOS and uploads these files to that draft:
   - `DiffStation-0.2.0-x64-nsis.exe`: the Windows installer
   - `DiffStation-0.2.0-x64-portable.exe`: Windows, no install
   - `DiffStation-0.2.0.AppImage`: Linux
   - `DiffStation-0.2.0-mac-arm64.dmg` and `.zip`: macOS on Apple Silicon (M1 and later)
   - `DiffStation-0.2.0-mac-x64.dmg` and `.zip`: macOS on Intel
   - `latest.yml`, `latest-linux.yml` and `latest-mac.yml` (the update feeds), plus `.blockmap` files
4. Check the draft, write the release notes and publish it.

The workflow stops if the tag doesn't match `package.json`. The update files must describe the same version as the installers.

It also stops if the tag already has a published release, or more than one draft. To build a version again, delete its release first. If a build fails, **Re-run failed jobs** uploads into the same draft.

The same files are attached to the workflow run as artifacts.

## Builds without a release

Every push to `main` and every pull request runs the `build` workflow (`.github/workflows/build.yml`) on **Linux only**: it checks, builds and packages, and keeps nothing. Pushes that change only Markdown or `docs/` don't run it, and a newer push stops the run still going for the same branch. This keeps Actions minutes and artifact storage low: on a private repository, macOS minutes count 10 times and Windows minutes twice, and one full set of packages is about 1 GB.

To get packages for testing, start it by hand: **Actions → build → Run workflow**, with **Platforms** set to `all` (Windows, Linux and both kinds of Mac) or `linux`. That run keeps the packages for 3 days: **Actions → build → the run → Artifacts**, one zip per platform (`DiffStation-Windows`, `DiffStation-Linux`, `DiffStation-macOS-arm64`, `DiffStation-macOS-x64`).

### How the Intel Mac build is made

GitHub's macOS runners are Apple Silicon. The Intel package is built on one too: after `npm run build`, `scripts/use-native-arch.mjs x64` replaces the parts of `node_modules` that are machine code with their Intel versions:
- dugite's bundled Git, downloaded again with its checksum checked;
- the terminal's `@lydell/node-pty-darwin-x64`;
- the file watcher's `@parcel/watcher-darwin-x64`.

The JavaScript is the same for both. The script stops if the Git it got is not an Intel binary.

## How updates reach users

DiffStation uses [electron-updater](https://www.electron.build/auto-update) (MIT). It reads `latest.yml` (Windows) or `latest-linux.yml` (Linux) from the newest published release, not from drafts or pre-releases.

- It checks 15 seconds after start and then every 4 hours, while **Settings → Updates → Check for updates automatically** is on (the default). People can also check from that screen or from the command palette.
- A newer version downloads in the background. Its SHA-512 checksum is verified against the feed file.
- A banner then offers **Restart to update**. If ignored, the update installs when DiffStation quits.
- The request goes to GitHub and contains no information about the user or their repositories.

What updates itself:

| Build | Updates |
|---|---|
| Windows installer (NSIS) | Yes |
| Windows portable `.exe` | No: Settings says to download the new version |
| Linux AppImage | Yes: the AppImage file is replaced |
| macOS | No: updates on macOS need a signed and notarized app. Download the new version from the release |

The update feed is configured by `publish` in `electron-builder.yml`. `RELEASES_URL` in `src/renderer/src/appInfo.ts` must point to the same repository.

## Testing updates locally

In a development build, set `DIFFSTATION_UPDATE_DEV_CONFIG` to an `app-update.yml`. The updater then reads that file instead of the packaged one, for example a generic provider served from localhost:

```yaml
provider: generic
url: http://127.0.0.1:8080/
```

That folder needs a `latest-linux.yml` (or `latest.yml`) and the file it names.

## Code signing (not set up yet)

Windows builds are unsigned, so SmartScreen warns on first download. Open-source projects can get a free certificate through [SignPath.io](https://signpath.io/). Once the project is accepted:

1. Sign during packaging, using electron-builder's custom `sign` hook (`win.signtoolOptions.sign`), which calls SignPath for each `.exe`. Don't sign after packaging: signing changes the files, so the checksums in `latest.yml` would no longer match and every update would fail its check.
2. Set `win.publisherName` in `electron-builder.yml` to the certificate's name. electron-updater then accepts only updates signed by that publisher.

### macOS

The Mac app is signed *ad hoc* (`mac.identity: '-'` in `electron-builder.yml`), not with an Apple Developer ID, and isn't notarized. Apple Silicon Macs need at least that signature to start the app. Gatekeeper still warns the first time:

- Right-click (or Control-click) DiffStation in Applications → **Open** → **Open**. Later starts work normally.
- On macOS 15 and later, if there is no Open button: try to open it once, then **System Settings → Privacy & Security → Open Anyway**.
- From a terminal, removing the download mark also works: `xattr -dr com.apple.quarantine /Applications/DiffStation.app`

To sign and notarize properly later, you need an Apple Developer account. Then:
1. Remove `identity: '-'` and `hardenedRuntime: false` from `electron-builder.yml`.
2. Give the workflow the certificate (`CSC_LINK`, `CSC_KEY_PASSWORD`) and notarization credentials (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) as secrets.
3. Automatic updates could then be turned on for macOS (`src/main/updater.ts`). For updates, both Mac builds must share one `latest-mac.yml`, so the two Mac jobs would need to become one.
