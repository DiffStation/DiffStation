# Releasing GitDesk

Releases are GitHub releases of this repository. Installed copies check them for updates.

## Make a release

1. Set `"version"` in `package.json` (for example `0.2.0`) and commit.
2. Tag the commit and push the tag:
   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```
3. The `release` workflow (`.github/workflows/release.yml`) builds on Windows and Linux. It uploads these files to a **draft** release:
   - `GitDesk-0.2.0-x64-nsis.exe`: the installer
   - `GitDesk-0.2.0-x64-portable.exe`
   - `GitDesk-0.2.0-x86_64.AppImage`
   - `latest.yml` and `latest-linux.yml`, plus the `.blockmap` files
4. Check the draft, write the release notes and publish it.

The workflow stops if the tag doesn't match `package.json`. The update files must describe the same version as the installers.

## How updates reach users

GitDesk uses [electron-updater](https://www.electron.build/auto-update) (MIT). It reads `latest.yml` (Windows) or `latest-linux.yml` (Linux) from the newest published release, not from drafts or pre-releases.

- It checks 15 seconds after start and then every 4 hours, while **Settings → Updates → Check for updates automatically** is on (the default). People can also check from that screen or from the command palette.
- A newer version downloads in the background. Its SHA-512 checksum is verified against the feed file.
- A banner then offers **Restart to update**. If ignored, the update installs when GitDesk quits.
- The request goes to GitHub and contains no information about the user or their repositories.

What updates itself:

| Build | Updates |
|---|---|
| Windows installer (NSIS) | Yes |
| Windows portable `.exe` | No: Settings says to download the new version |
| Linux AppImage | Yes: the AppImage file is replaced |
| macOS | No: updates on macOS need a signed and notarized app |

The update feed is configured by `publish` in `electron-builder.yml`. `RELEASES_URL` in `src/renderer/src/appInfo.ts` must point to the same repository.

## Testing updates locally

In a development build, set `GITDESK_UPDATE_DEV_CONFIG` to an `app-update.yml`. The updater then reads that file instead of the packaged one, for example a generic provider served from localhost:

```yaml
provider: generic
url: http://127.0.0.1:8080/
```

That folder needs a `latest-linux.yml` (or `latest.yml`) and the file it names.

## Code signing (not set up yet)

Windows builds are unsigned, so SmartScreen warns on first download. Open-source projects can get a free certificate through [SignPath.io](https://signpath.io/). Once the project is accepted:

1. Sign during packaging, using electron-builder's custom `sign` hook (`win.signtoolOptions.sign`), which calls SignPath for each `.exe`. Don't sign after packaging: signing changes the files, so the checksums in `latest.yml` would no longer match and every update would fail its check.
2. Set `win.publisherName` in `electron-builder.yml` to the certificate's name. electron-updater then accepts only updates signed by that publisher.
