// Diff images for pull requests (see src/shared/diffImages.ts): which drawings and models a branch
// changes, whether the repository has the workflows that make the pictures, and adding them.
import { mkdir, writeFile, access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DiffImagesInfo } from '../../shared/api'
import {
  DIFF_IMAGES_FILES,
  DIFF_IMAGES_PUBLISH_WORKFLOW,
  DIFF_IMAGES_WORKFLOW,
  diffImagesPublishWorkflow,
  diffImagesWorkflow
} from '../../shared/diffImages'
import { git } from '../git/exec'

async function hasFile(repo: string, rev: string, path: string): Promise<boolean> {
  try {
    await git(['cat-file', '-e', `${rev}:${path}`], repo)
    return true
  } catch {
    return false
  }
}

/** For a branch to be merged into baseTip (a remote-tracking ref the last fetch left). */
export async function diffImagesInfo(repo: string, baseTip: string): Promise<DiffImagesInfo> {
  let files: string[] = []
  try {
    const out = await git(['diff', '--name-only', '--no-renames', '-z', `${baseTip}...HEAD`], repo)
    files = out.split('\0').filter((p) => p && DIFF_IMAGES_FILES.test(p))
  } catch {
    // No shared history with the base (or no base yet): nothing to say.
  }
  const [inBranch, inBase, publish] = await Promise.all([
    hasFile(repo, 'HEAD', DIFF_IMAGES_WORKFLOW),
    hasFile(repo, baseTip, DIFF_IMAGES_WORKFLOW),
    hasFile(repo, baseTip, DIFF_IMAGES_PUBLISH_WORKFLOW)
  ])
  return { files, workflow: inBranch || inBase, publish }
}

/** Writes the two workflows into the working copy (keeping any already there); returns those written. */
export async function addDiffImagesWorkflows(repo: string): Promise<string[]> {
  const written: string[] = []
  for (const [path, text] of [
    [DIFF_IMAGES_WORKFLOW, diffImagesWorkflow()],
    [DIFF_IMAGES_PUBLISH_WORKFLOW, diffImagesPublishWorkflow()]
  ] as const) {
    const full = join(repo, path)
    const exists = await access(full).then(
      () => true,
      () => false
    )
    if (exists) continue
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, text)
    written.push(path)
  }
  return written
}
