// The files a commit changed: see src/shared/patchFiles.ts (the main process reads patches with it too).
export { commitFiles, type CommitFile } from '../../shared/patchFiles'

/** Up to two initials for an avatar: "Ada Lovelace" → "AL". */
export function initials(name: string): string {
  const words = name.trim().split(/[\s._-]+/).filter(Boolean)
  if (!words.length) return '?'
  const first = [...words[0]][0] ?? ''
  const last = words.length > 1 ? ([...words[words.length - 1]][0] ?? '') : ''
  return (first + last).toUpperCase()
}

/** A stable hue (0-359) for a name, so the same author always gets the same avatar colour. */
export function nameHue(name: string): number {
  let h = 0
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.codePointAt(0)!) >>> 0
  return h % 360
}
