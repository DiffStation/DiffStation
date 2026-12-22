// The Monaco side of MergeEditor: the Current and Incoming versions (read only) and the Result,
// an ordinary editable model holding the whole merged file. Unresolved conflicts are Git
// conflict markers in it, so they can be resolved by typing as well as with the buttons.
//
// Each conflict's place in the Result is a tracked decoration range that follows edits and
// undo. The buttons replace that range (one undo step each); a conflict is resolved once its
// range no longer holds start and end markers. Results are kept per file (MergeDrafts), with
// their undo history, until saved or until the file's versions change.
import type * as Monaco from 'monaco-editor/editor'
import { choiceLines, isResolved, matchingChoice, type Choice, type MergeDoc } from '../mergeDoc'

type M = typeof import('../monaco')
type Editor = Monaco.editor.IStandaloneCodeEditor
type Model = Monaco.editor.ITextModel

export const MERGE_LINE_HEIGHT = 19
const ZONE_HEIGHT = 28

export type Pane = 'ours' | 'theirs' | 'result'

export interface MergeZoneSlot {
  key: string
  node: HTMLElement
  pane: Pane
  /** Conflict index. */
  index: number
}

export interface RegionState {
  resolved: boolean
  /** The version the result is, when it is exactly one of the choices. */
  choice: Choice | null
  /** The region holds no lines (a version with nothing in it was chosen, or its lines deleted). */
  empty: boolean
}

export interface MergeState {
  regions: RegionState[]
  /** The conflict the cursor is in or was last taken to, or -1. */
  current: number
}

export interface MergeEditorsCallbacks {
  onZones(slots: MergeZoneSlot[]): void
  onState(state: MergeState): void
  onAnnounce(text: string): void
  onSave(): void
}

/** A file's result while it is being merged. Outlives the editors (switching files keeps it). */
export interface MergeDraft {
  key: string
  /** The versions it was made from: a draft only applies to the same ones. */
  source: string
  doc: MergeDoc
  ours: Model
  theirs: Model
  result: Model
  /** Decoration ids of the conflicts' ranges in `result`. */
  regionIds: string[]
  /** Marks on the lines taken from one side alone (MergeDoc.taken); they follow edits. */
  takenIds: string[]
  /**
   * Where an empty region's text goes when the region is at the end of a line (true: after
   * that line) — needed only when the two can't be told apart (an empty last line).
   */
  after: boolean[]
  viewState: Monaco.editor.ICodeEditorViewState | null
  sideState: (Monaco.editor.ICodeEditorViewState | null)[]
}

const drafts = new Map<string, MergeDraft>()
const MAX_DRAFTS = 20

export function disposeDraft(key: string): void {
  const d = drafts.get(key)
  if (!d) return
  drafts.delete(key)
  d.ours.dispose()
  d.theirs.dispose()
  d.result.dispose()
}

/** The draft for a file and its versions: the one kept from before, or a new one. */
export function getDraft(m: M, key: string, source: string, doc: MergeDoc, language: string): MergeDraft {
  const old = drafts.get(key)
  if (old && old.source === source && !old.result.isDisposed()) {
    drafts.delete(key) // re-insert: most recently used last
    drafts.set(key, old)
    return old
  }
  if (old) disposeDraft(key)
  const { monaco } = m
  const eol = doc.eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF
  const make = (lines: string[]) => {
    const model = monaco.editor.createModel(lines.join(doc.eol), language)
    model.setEOL(eol)
    return model
  }
  const result = make(doc.result)
  const regionIds = result.deltaDecorations(
    [],
    doc.regions.map((r) => ({
      range: new monaco.Range(r.start, 1, r.end, result.getLineMaxColumn(r.end)),
      options: { stickiness: monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges }
    }))
  )
  const draft: MergeDraft = {
    key,
    source,
    doc,
    ours: make(doc.ours),
    theirs: make(doc.theirs),
    result,
    regionIds,
    takenIds: result.deltaDecorations([], takenDecorations(m, doc)),
    after: doc.regions.map(() => false),
    viewState: null,
    sideState: [null, null]
  }
  drafts.set(key, draft)
  while (drafts.size > MAX_DRAFTS) disposeDraft(drafts.keys().next().value!)
  return draft
}

/** Marks the lines taken from one side alone, with what they are on hover. */
function takenDecorations(m: M, doc: MergeDoc): Monaco.editor.IModelDeltaDecoration[] {
  const { monaco } = m
  return doc.taken.map((t) => ({
    range: new monaco.Range(t.start, 1, t.end, 1),
    options: {
      isWholeLine: true,
      stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      linesDecorationsClassName: `mg-taken mg-taken-${t.side}`,
      hoverMessage: {
        value: `Only the ${t.side === 'ours' ? 'current' : 'incoming'} version changed ${t.start === t.end ? 'this line' : 'these lines'}, so ${t.start === t.end ? 'it was' : 'they were'} taken from it. Git leaves ${t.start === t.end ? 'it' : 'them'} inside a bigger conflict.`
      }
    }
  }))
}

/** The result text to save: the model's lines with the file's line ending. */
export function draftText(d: MergeDraft): string {
  const value = d.result.getValue() // with the model's line ending, which is the file's
  if (value === '') return ''
  return value + (d.doc.finalNewline ? d.doc.eol : '')
}

interface Zone {
  id: string
  zone: Monaco.editor.IViewZone
  node: HTMLElement
}

export class MergeEditors {
  private editors: Record<Pane, Editor>
  private disposables: Monaco.IDisposable[] = []
  private zones: Record<Pane, Zone[]> = { ours: [], theirs: [], result: [] }
  private resultDecos: Monaco.editor.IEditorDecorationsCollection
  private sideDecos: Monaco.editor.IEditorDecorationsCollection[]
  private current = -1
  private refreshTimer = 0
  private disposed = false
  private lastState = ''

  constructor(
    private m: M,
    hosts: Record<Pane, HTMLElement>,
    private draft: MergeDraft,
    labels: { ours: string; theirs: string },
    private cb: MergeEditorsCallbacks
  ) {
    const { monaco } = m
    const font = getComputedStyle(hosts.result).getPropertyValue('--mono').trim() || 'monospace'
    const create = (pane: Pane, model: Model, ariaLabel: string) =>
      monaco.editor.create(hosts[pane], {
        model,
        readOnly: pane !== 'result',
        domReadOnly: pane !== 'result',
        automaticLayout: true,
        fontFamily: font,
        fontSize: 12,
        lineHeight: MERGE_LINE_HEIGHT,
        minimap: { enabled: false },
        folding: false,
        glyphMargin: false,
        lineDecorationsWidth: 14,
        scrollBeyondLastLine: false,
        contextmenu: pane === 'result',
        links: false,
        occurrencesHighlight: 'off',
        renderLineHighlight: 'line',
        renderLineHighlightOnlyWhenFocus: true,
        bracketPairColorization: { enabled: false },
        guides: { indentation: false },
        stickyScroll: { enabled: false },
        unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
        overviewRulerLanes: 2,
        hideCursorInOverviewRuler: true,
        overviewRulerBorder: false,
        fixedOverflowWidgets: true,
        scrollbar: { verticalScrollbarSize: 12, horizontalScrollbarSize: 12, alwaysConsumeMouseWheel: false },
        ariaLabel
      })
    this.editors = {
      ours: create('ours', draft.ours, `${labels.ours}, read only`),
      theirs: create('theirs', draft.theirs, `${labels.theirs}, read only`),
      result: create('result', draft.result, 'Result. Conflicts are marked with conflict markers. F7: next conflict.')
    }
    const result = this.editors.result
    this.resultDecos = result.createDecorationsCollection()
    this.sideDecos = [this.editors.ours.createDecorationsCollection(), this.editors.theirs.createDecorationsCollection()]

    this.addZones()
    this.decorateSides()

    result.addCommand(monaco.KeyCode.F7, () => this.step(1))
    result.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F7, () => this.step(-1))
    result.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => this.cb.onSave())
    for (const pane of ['ours', 'theirs'] as const) {
      this.editors[pane].addCommand(monaco.KeyCode.F7, () => this.step(1))
      this.editors[pane].addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F7, () => this.step(-1))
    }

    this.disposables.push(
      draft.result.onDidChangeContent(() => this.scheduleRefresh()),
      result.onDidChangeCursorPosition((e) => {
        const i = this.regionAt(e.position.lineNumber)
        if (i !== -1 && i !== this.current) {
          this.current = i
          this.revealSides(i)
          this.emitState()
        }
      })
    )

    if (draft.viewState) result.restoreViewState(draft.viewState)
    if (draft.sideState[0]) this.editors.ours.restoreViewState(draft.sideState[0])
    if (draft.sideState[1]) this.editors.theirs.restoreViewState(draft.sideState[1])
    this.refresh()
    if (!draft.viewState) {
      const first = this.states().findIndex((s) => !s.resolved)
      if (first !== -1) this.goTo(first, false)
    }
  }

  // ---- Regions ----

  /** A conflict's lines in the result [start, end], or null when it holds none (then `at`). */
  private region(i: number): { start: number; end: number } | { at: Monaco.IPosition } {
    const model = this.draft.result
    const r = model.getDecorationRange(this.draft.regionIds[i])
    if (!r || r.isEmpty()) return { at: r ? r.getStartPosition() : { lineNumber: 1, column: 1 } }
    let start = r.startLineNumber
    let end = r.endLineNumber
    // A range that starts at the very end of a line (grown by an insertion there) or ends at
    // the very start of one covers no characters of that line.
    if (r.startColumn > 1 && r.startColumn === model.getLineMaxColumn(start) && end > start) start++
    if (r.endColumn === 1 && end > start) end--
    return { start, end }
  }

  /** The line the conflict's zone goes after (0: above the first line). */
  private zoneLine(i: number): number {
    const r = this.region(i)
    if ('start' in r) return r.start - 1
    return r.at.column > 1 || this.draft.after[i] ? r.at.lineNumber : r.at.lineNumber - 1
  }

  private regionAt(line: number): number {
    for (let i = 0; i < this.draft.regionIds.length; i++) {
      const r = this.region(i)
      if ('start' in r && line >= r.start && line <= r.end) return i
    }
    return -1
  }

  private states(): RegionState[] {
    const model = this.draft.result
    return this.draft.doc.regions.map((reg, i) => {
      const r = this.region(i)
      if (!('start' in r)) return { resolved: true, choice: matchingChoice(reg.conflict, []), empty: true }
      const lines = model.getLinesContent().slice(r.start - 1, r.end)
      return { resolved: isResolved(lines.join('\n')), choice: matchingChoice(reg.conflict, lines), empty: false }
    })
  }

  /** The edit that makes conflict i's text these lines, or null if it already holds none. */
  private editFor(i: number, lines: string[]): Monaco.editor.IIdentifiedSingleEditOperation | null {
    const { monaco } = this.m
    const model = this.draft.result
    const eol = model.getEOL()
    const text = lines.join(eol)
    const r = this.region(i)
    if (!('start' in r)) {
      if (lines.length === 0) return null
      const { lineNumber, column } = r.at
      const range = new monaco.Range(lineNumber, column, lineNumber, column)
      if (model.getValueLength() === 0) return { range, text }
      return { range, text: column > 1 || this.draft.after[i] ? eol + text : text + eol }
    }
    if (lines.length > 0) return { range: new monaco.Range(r.start, 1, r.end, model.getLineMaxColumn(r.end)), text }
    // No lines: remove the region's lines with one line break, leaving the range empty.
    this.draft.after[i] = false
    if (r.end < model.getLineCount()) return { range: new monaco.Range(r.start, 1, r.end + 1, 1), text: '' }
    if (r.start === 1) return { range: model.getFullModelRange(), text: '' }
    this.draft.after[i] = true
    return {
      range: new monaco.Range(r.start - 1, model.getLineMaxColumn(r.start - 1), r.end, model.getLineMaxColumn(r.end)),
      text: ''
    }
  }

  /** Replace a conflict's text with a version (one undo step). */
  choose(i: number, choice: Choice): void {
    const edit = this.editFor(i, choiceLines(this.draft.doc.regions[i].conflict, choice))
    if (edit) {
      const editor = this.editors.result
      editor.pushUndoStop()
      editor.executeEdits('merge-choice', [edit])
      editor.pushUndoStop()
      this.refresh()
    }
    this.goTo(i, false)
    this.cb.onAnnounce(`Conflict ${i + 1}: ${CHOICE_NAMES[choice]}`)
  }

  /** Every unresolved conflict to one version. One undo step. */
  chooseAll(choice: 'ours' | 'theirs'): void {
    const states = this.states()
    const editor = this.editors.result
    editor.pushUndoStop()
    // From the last conflict up, so the ranges still to be replaced don't move.
    for (let i = states.length - 1; i >= 0; i--) {
      if (states[i].resolved) continue
      const edit = this.editFor(i, choiceLines(this.draft.doc.regions[i].conflict, choice))
      if (edit) editor.executeEdits('merge-choice', [edit])
    }
    editor.pushUndoStop()
    this.refresh()
    this.cb.onAnnounce(`All conflicts: ${CHOICE_NAMES[choice]}`)
  }

  /** Back to the result as it was first built (one undo step). */
  reset(): void {
    const { monaco } = this.m
    const model = this.draft.result
    const editor = this.editors.result
    editor.pushUndoStop()
    editor.executeEdits('merge-reset', [{ range: model.getFullModelRange(), text: this.draft.doc.result.join(model.getEOL()) }])
    editor.pushUndoStop()
    this.draft.regionIds = model.deltaDecorations(
      this.draft.regionIds,
      this.draft.doc.regions.map((r) => ({
        range: new monaco.Range(r.start, 1, r.end, model.getLineMaxColumn(r.end)),
        options: { stickiness: monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges }
      }))
    )
    this.draft.takenIds = model.deltaDecorations(this.draft.takenIds, takenDecorations(this.m, this.draft.doc))
    this.draft.after = this.draft.doc.regions.map(() => false)
    this.refresh()
    this.cb.onAnnounce('Result reset')
  }

  // ---- Navigation ----

  /** The next (1) or previous (-1) conflict from the cursor, unresolved ones first. */
  step(dir: 1 | -1): void {
    const count = this.draft.regionIds.length
    if (count === 0) return
    const states = this.states()
    const pos = this.editors.result.getPosition()?.lineNumber ?? 1
    const line = (i: number) => this.zoneLine(i) + 1
    const order: number[] = []
    for (let k = 0; k < count; k++) order.push(k)
    order.sort((a, b) => line(a) - line(b))
    const pick = (only: (i: number) => boolean) => {
      const list = order.filter(only)
      if (list.length === 0) return -1
      const cur = this.current !== -1 && this.regionAt(pos) === this.current ? this.current : -1
      if (dir === 1) return list.find((i) => (cur === -1 ? line(i) > pos : line(i) > line(cur))) ?? list[0]
      return [...list].reverse().find((i) => (cur === -1 ? line(i) < pos : line(i) < line(cur))) ?? list[list.length - 1]
    }
    let i = pick((k) => !states[k].resolved)
    if (i === -1) i = pick(() => true)
    this.goTo(i, true)
  }

  goTo(i: number, announce: boolean): void {
    const editor = this.editors.result
    const r = this.region(i)
    const line = 'start' in r ? r.start : Math.max(1, this.zoneLine(i) + ('at' in r && (r.at.column > 1 || this.draft.after[i]) ? 0 : 1))
    editor.setPosition({ lineNumber: line, column: 1 })
    const end = 'start' in r ? r.end : line
    editor.revealRangeInCenterIfOutsideViewport({ startLineNumber: Math.max(1, line - 1), startColumn: 1, endLineNumber: end, endColumn: 1 })
    this.current = i
    this.revealSides(i)
    this.emitState()
    if (announce) {
      const s = this.states()[i]
      this.cb.onAnnounce(`Conflict ${i + 1} of ${this.draft.regionIds.length}${s.resolved ? ', resolved' : ''}`)
    }
  }

  private revealSides(i: number): void {
    const c = this.draft.doc.regions[i].conflict
    const reveal = (editor: Editor, start: number, len: number) => {
      const first = Math.max(1, start)
      editor.revealRangeInCenterIfOutsideViewport({
        startLineNumber: first,
        startColumn: 1,
        endLineNumber: Math.max(first, start + len),
        endColumn: 1
      })
    }
    reveal(this.editors.ours, c.oursStart, c.ours.length)
    reveal(this.editors.theirs, c.theirsStart, c.theirs.length)
  }

  focus(): void {
    this.editors.result.focus()
  }

  // ---- Zones and decorations ----

  private addZones(): void {
    const slots: MergeZoneSlot[] = []
    const add = (pane: Pane, afterLineNumber: number, index: number) => {
      const node = document.createElement('div')
      node.className = `mg-zone mg-zone-${pane}`
      const zone: Monaco.editor.IViewZone = { afterLineNumber, heightInPx: ZONE_HEIGHT, domNode: node }
      this.editors[pane].changeViewZones((acc) => {
        this.zones[pane].push({ id: acc.addZone(zone), zone, node })
      })
      slots.push({ key: `${pane}:${index}`, node, pane, index })
    }
    this.draft.doc.regions.forEach((reg, i) => {
      add('ours', reg.conflict.oursStart, i)
      add('theirs', reg.conflict.theirsStart, i)
      add('result', this.zoneLine(i), i)
    })
    this.cb.onZones(slots)
  }

  private decorateSides(): void {
    const { monaco } = this.m
    const deco = (start: number, len: number, cls: string, ruler: string): Monaco.editor.IModelDeltaDecoration[] =>
      len === 0
        ? []
        : [
            {
              range: new monaco.Range(start + 1, 1, start + len, 1),
              options: {
                isWholeLine: true,
                className: cls,
                linesDecorationsClassName: `${cls}-bar`,
                overviewRuler: { color: ruler, position: monaco.editor.OverviewRulerLane.Full }
              }
            }
          ]
    const ours = this.m.cssColor('--accent')
    const theirs = this.m.cssColor('--ren')
    this.sideDecos[0].set(this.draft.doc.regions.flatMap((r) => deco(r.conflict.oursStart, r.conflict.ours.length, 'mg-ours', ours)))
    this.sideDecos[1].set(this.draft.doc.regions.flatMap((r) => deco(r.conflict.theirsStart, r.conflict.theirs.length, 'mg-theirs', theirs)))
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer) return
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = 0
      if (!this.disposed) this.refresh()
    }, 30)
  }

  /** Restyle the result's conflicts, move its zones, and report the state. */
  private refresh(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = 0
    }
    const { monaco } = this.m
    const model = this.draft.result
    const states = this.states()
    const open = this.m.cssColor('--del')
    const decos: Monaco.editor.IModelDeltaDecoration[] = []
    const line = (n: number, cls: string, ruler?: string) =>
      decos.push({
        range: new monaco.Range(n, 1, n, 1),
        options: {
          isWholeLine: true,
          className: cls,
          linesDecorationsClassName: `${cls}-bar`,
          ...(ruler ? { overviewRuler: { color: ruler, position: monaco.editor.OverviewRulerLane.Full } } : {})
        }
      })
    states.forEach((s, i) => {
      const r = this.region(i)
      if (!('start' in r)) return
      if (s.resolved) {
        for (let n = r.start; n <= r.end; n++) line(n, 'mg-done')
        return
      }
      // Unresolved: color the parts between the markers.
      let part: 'ours' | 'base' | 'theirs' | null = null
      for (let n = r.start; n <= r.end; n++) {
        const text = model.getLineContent(n)
        if (/^<{7}(?: |$)/.test(text)) {
          part = 'ours'
          line(n, 'mg-marker', open)
        } else if (/^\|{7}(?: |$)/.test(text) && part === 'ours') {
          part = 'base'
          line(n, 'mg-marker')
        } else if (/^={7}$/.test(text) && part !== null && part !== 'theirs') {
          part = 'theirs'
          line(n, 'mg-marker')
        } else if (/^>{7}(?: |$)/.test(text)) {
          part = null
          line(n, 'mg-marker')
        } else line(n, part === 'ours' ? 'mg-ours' : part === 'theirs' ? 'mg-theirs' : part === 'base' ? 'mg-base' : 'mg-open')
      }
    })
    this.resultDecos.set(decos)

    // Keep each zone above its conflict.
    this.editors.result.changeViewZones((acc) => {
      this.zones.result.forEach((z, i) => {
        const after = this.zoneLine(i)
        if (z.zone.afterLineNumber !== after) {
          z.zone.afterLineNumber = after
          acc.layoutZone(z.id)
        }
      })
    })
    this.emitState(states)
  }

  private emitState(states = this.states()): void {
    const state: MergeState = { regions: states, current: this.current }
    const json = JSON.stringify(state)
    if (json === this.lastState) return
    this.lastState = json
    this.cb.onState(state)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    clearTimeout(this.refreshTimer)
    this.draft.viewState = this.editors.result.saveViewState()
    this.draft.sideState = [this.editors.ours.saveViewState(), this.editors.theirs.saveViewState()]
    for (const d of this.disposables) d.dispose()
    this.resultDecos.clear()
    for (const d of this.sideDecos) d.clear()
    // The models belong to the draft: dispose the editors only.
    for (const e of Object.values(this.editors)) e.dispose()
  }
}

export const CHOICE_NAMES: Record<Choice, string> = {
  ours: 'current version',
  theirs: 'incoming version',
  'ours-theirs': 'both, current first',
  'theirs-ours': 'both, incoming first'
}
