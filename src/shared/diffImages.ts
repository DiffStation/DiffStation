// Diff images for pull requests: pictures of the drawings and models a pull request changes, made by
// a GitHub Actions workflow in the repository (actions/diff-images) and posted as a comment.
// Shared by the main process (is the workflow there?) and the Create pull request dialog.

/** In a pull request's description: make the pictures for it. */
export const DIFF_IMAGES_MARKER = '<!-- diffstation:diff-images -->'

/** Files the pictures are made for (EasyEDA Standard .json files are found by the workflow too). */
export const DIFF_IMAGES_FILES = /\.(kicad_sch|kicad_pcb|epro|esch|epcb|schdoc|pcbdoc|dxf|drawio|stp|step|igs|iges|brep)$/i

/** The two workflows, as the repository keeps them. */
export const DIFF_IMAGES_WORKFLOW = '.github/workflows/diffstation-diff-images.yml'
export const DIFF_IMAGES_PUBLISH_WORKFLOW = '.github/workflows/diffstation-diff-images-publish.yml'

/** The actions the workflows use, at this version of DiffStation. */
const ACTION = 'its-ahsanhabib/DiffStation/actions/diff-images'
export const DIFF_IMAGES_ACTION_REF = 'main'

// ${{ … }} is GitHub's, not JavaScript's: written as '$' + '{{' so these stay plain strings.
const gh = (expr: string) => '$' + `{{ ${expr} }}`

export function diffImagesWorkflow(ref = DIFF_IMAGES_ACTION_REF): string {
  return `# Pictures of the drawings and models (KiCad, EasyEDA, Altium, DXF, draw.io, STEP, IGES, BREP) a
# pull request changes, made by DiffStation: https://github.com/its-ahsanhabib/DiffStation
#
# Runs for pull requests whose description has ${DIFF_IMAGES_MARKER} (DiffStation adds it when
# "Add diff images" is ticked). It only reads the repository: the pictures are kept with this run,
# and "DiffStation diff images (publish)" posts them on the pull request.
name: DiffStation diff images

on:
  pull_request:
    types: [opened, synchronize, reopened, edited]

permissions:
  contents: read

concurrency:
  group: diffstation-diff-images-${gh('github.event.pull_request.number')}
  cancel-in-progress: true

jobs:
  pictures:
    if: contains(github.event.pull_request.body, '${DIFF_IMAGES_MARKER}')
    runs-on: ubuntu-24.04
    timeout-minutes: 40
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${gh('github.event.pull_request.head.sha')}
          fetch-depth: 0
          persist-credentials: false
          path: repository
      - uses: ${ACTION}@${ref}
        with:
          repository: repository
          base: ${gh('github.event.pull_request.base.sha')}
          head: ${gh('github.event.pull_request.head.sha')}
          pull-request: ${gh('github.event.pull_request.number')}
`
}

export function diffImagesPublishWorkflow(ref = DIFF_IMAGES_ACTION_REF): string {
  return `# Posts the pictures "DiffStation diff images" made as a comment on the pull request, and keeps
# them on the diffstation-diff-images branch so the comment can show them.
#
# A separate workflow so that pull requests from forks get pictures too: the one that reads their
# files can't write, and this one, which can, never runs their code. It runs from the default
# branch, so it must be there before it can post anything.
name: DiffStation diff images (publish)

on:
  workflow_run:
    workflows: [DiffStation diff images]
    types: [completed]

permissions:
  actions: read
  contents: write
  pull-requests: write

concurrency:
  group: diffstation-diff-images-publish
  cancel-in-progress: false

jobs:
  publish:
    if: github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'pull_request'
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: ${ACTION}/publish@${ref}
`
}
