# Diff images on pull requests

A pull request on GitHub that changes a drawing or a model can get a comment with pictures of the changes, drawn as DiffStation draws them. Reviewers see what changed without installing anything.

| File | Picture |
|---|---|
| KiCad (`.kicad_sch`, `.kicad_pcb`), EasyEDA (`.json`, `.epro`, `.esch`, `.epcb`), Altium (`.SchDoc`, `.PcbDoc`), DXF | Overlay: red is only before, green only after, grey unchanged |
| STEP, IGES, BREP | 3D overlay from a fitted angle, with the list of parts that changed or moved |
| draw.io | Before and after side by side, with the changed shapes marked |

A GitHub Actions workflow in your repository makes the pictures, and nothing leaves GitHub. github.com only for now.

## Asking for pictures

In DiffStation, **Pull requests → New pull request**. When the branch changes drawings or models, the dialog lists them under **Add diff images**, ticked. It adds `<!-- diffstation:diff-images -->` to the description, which is what the workflow looks for. You can also type that line into a pull request's description yourself, from anywhere: the workflow runs when the description is edited, and again on every push.

## Setting up a repository (once)

The repository needs two workflows. In the dialog, **Add the workflows** writes them to your working copy:

- `.github/workflows/diffstation-diff-images.yml` draws the pictures. It runs on the pull request and can only read the repository.
- `.github/workflows/diffstation-diff-images-publish.yml` posts them. It runs after the first one, from the default branch, with permission to push to the `diffstation-diff-images` branch and to comment.

Commit them and get them into the default branch (`main`): GitHub only runs a `workflow_run` workflow, as the publish one is, from there. After that, every pull request that asks gets its pictures, including pull requests from forks.

GitHub Actions must be allowed for the repository (**Settings → Actions → General**), including actions from other repositories, since the workflows use DiffStation's. Each workflow asks for the permissions it needs itself (the publish one for `contents: write` and `pull-requests: write`), whatever the repository's default for `GITHUB_TOKEN`.

## What happens

1. **DiffStation diff images** checks out the pull request, finds the drawings and models it changes since it left the base branch, installs DiffStation (and KiCad, when a KiCad file changed), and takes one picture per file with the DiffStation viewers in a virtual screen. They're kept with the run for 3 days.
2. **DiffStation diff images (publish)** checks the pictures (only PNG files with the expected names, and the pull request must still be at the commit they were made for), commits them to the `diffstation-diff-images` branch under `pr-<number>/<commit>/`, and adds a comment showing them, or updates its comment on a later push.

The publish workflow never runs code from the pull request, so pictures for pull requests from forks are safe to post. The pictures of a private repository are only shown to people who can read it.

A first run takes a few minutes, mostly installing DiffStation (KiCad adds a few more). At most 20 pictures per pull request; further files are listed without one.

## The diffstation-diff-images branch

It holds only pictures, one folder per pull request with its newest pictures. Older pictures stay in the branch's history, so older comments still show them. You can delete the branch at any time; comments made before then lose their pictures.

## Using the actions in your own workflow

```yaml
- uses: actions/checkout@v4
  with: { ref: <head commit>, fetch-depth: 0, persist-credentials: false, path: repository }
- uses: its-ahsanhabib/DiffStation/actions/diff-images@main
  with:
    repository: repository
    base: <base commit>
    head: <head commit>
    pull-request: <number>
    # kicad: auto | always | never     kicad-ppa: ppa:kicad/kicad-9.0-releases     limit: 20
```

It uploads the pictures and `manifest.json` as the artifact `diffstation-diff-images`; `its-ahsanhabib/DiffStation/actions/diff-images/publish@main` in a `workflow_run` workflow posts them.

## Trying it locally

`actions/diff-images/take.sh` is what the action runs. On Linux with `xvfb-run`:

```bash
RUNNER_TEMP=/tmp/di REPO=<repository> BASE=<commit> HEAD=<commit> PULL=1 LIMIT=20 DIFFSTATION_PORT=5197 \
  bash actions/diff-images/take.sh
```

The pictures land in `/tmp/di/diffstation-diff-images`. The page it photographs is `src/renderer/src/components/CaptureView.tsx`, at `/?capture=1&repo=…&base=…&head=…` in the browser preview.
