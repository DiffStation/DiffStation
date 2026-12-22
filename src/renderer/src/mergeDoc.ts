// The merge editor's starting point, as plain data: the result text (agreed lines, with Git
// conflict markers where the sides disagree) and where each conflict is in the result and in
// both versions. No Monaco import: testable outside the browser.
import { merge3, splitText, type MergeChunk } from '../../shared/merge3'

export type Conflict = Extract<MergeChunk, { kind: 'conflict' }>
export type Choice = 'ours' | 'theirs' | 'ours-theirs' | 'theirs-ours'

export interface MergeRegion {
  conflict: Conflict
  /** Lines of the conflict in the result, 1-based and inclusive (the marker block at first). */
  start: number
  end: number
}

export interface MergeDoc {
  ours: string[]
  theirs: string[]
  /** Result lines to start from. */
  result: string[]
  regions: MergeRegion[]
  /**
   * Lines of the result taken from one side out of what Git leaves as one bigger conflict: only
   * that side changed them (1-based, inclusive).
   */
  taken: { start: number; end: number; side: 'ours' | 'theirs' }[]
  eol: '\n' | '\r\n'
  finalNewline: boolean
}

export interface SideLabels {
  ours: string
  theirs: string
}

/** The conflict as Git writes it (diff3 style when there is a common ancestor). */
export function markerBlock(c: Conflict, labels: SideLabels): string[] {
  return [
    `<<<<<<< ${labels.ours}`,
    ...c.ours,
    ...(c.base.length ? ['||||||| Common ancestor', ...c.base] : []),
    '=======',
    ...c.theirs,
    `>>>>>>> ${labels.theirs}`
  ]
}

export function buildMergeDoc(ours: string, base: string | null, theirs: string, labels: SideLabels): MergeDoc {
  const o = splitText(ours)
  const t = splitText(theirs)
  const chunks = merge3(o.lines, base === null ? null : splitText(base).lines, t.lines)
  const result: string[] = []
  const regions: MergeRegion[] = []
  const taken: MergeDoc['taken'] = []
  for (const c of chunks) {
    if (c.kind === 'ok') {
      if (c.split) taken.push({ start: result.length + 1, end: result.length + c.lines.length, side: c.split })
      result.push(...c.lines)
    } else {
      const block = markerBlock(c, labels)
      regions.push({ conflict: c, start: result.length + 1, end: result.length + block.length })
      result.push(...block)
    }
  }
  return { ours: o.lines, theirs: t.lines, result, regions, taken, eol: o.eol, finalNewline: o.finalNewline || t.finalNewline }
}

export function choiceLines(c: Conflict, choice: Choice): string[] {
  switch (choice) {
    case 'ours':
      return c.ours
    case 'theirs':
      return c.theirs
    case 'ours-theirs':
      return [...c.ours, ...c.theirs]
    case 'theirs-ours':
      return [...c.theirs, ...c.ours]
  }
}

const START = /^<{7}(?: |$)/m
const END = /^>{7}(?: |$)/m

/** A conflict is resolved once its start and end markers are gone from the result. */
export function isResolved(regionText: string): boolean {
  return !START.test(regionText) && !END.test(regionText)
}

/** Which choice the region's text is, if it is exactly one of them. */
export function matchingChoice(c: Conflict, lines: string[]): Choice | null {
  const same = (a: string[]) => a.length === lines.length && a.every((l, i) => l === lines[i])
  for (const choice of ['ours', 'theirs', 'ours-theirs', 'theirs-ours'] as const) if (same(choiceLines(c, choice))) return choice
  return null
}
