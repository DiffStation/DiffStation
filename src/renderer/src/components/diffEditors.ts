// The Monaco side of DiffView: one read-only editor (inline) or two (side by side), filled from
// a DiffDoc. File and hunk headers are view zones whose contents React renders (portals);
// in side by side, filler zones keep both sides aligned and their scrolling is linked.
// Line staging: the changed lines under the selections map back to diff lines (`raw` indices).
import type * as Monaco from 'monaco-editor/editor'
import { lineLabels, selectedChanges, type DiffDoc, type DocLine, type EditorDoc, type Zone } from '../diffDoc'
import type { TokenSpan } from '../monaco'

type M = typeof import('../monaco')
type Editor = Monaco.editor.IStandaloneCodeEditor

export const LINE_HEIGHT = 19
const TOKEN_MARGIN = 300
/** Files longer than this (old + new lines) are highlighted from the diff's lines only. */
const MAX_WHOLE_LINES = 40_000

export function zoneHeight(z: Zone, doc: DiffDoc): number {
  if (z.kind === 'file') return 30 + 18 * doc.files[z.file].meta.length
  if (z.kind === 'hunk' || z.kind === 'more') return 26
  if (z.kind === 'filler') return z.lines * LINE_HEIGHT
  return 32
}

export interface ZoneSlot {
  key: string
  node: HTMLElement
  zone: Zone
  /** 0: the inline editor or the left side; 1: the right side. */
  editor: number
}

export interface DiffEditorsCallbacks {
  /** The changed lines the selections cover (raw indices, sorted). */
  onTargets(raws: number[]): void
  onZones(slots: ZoneSlot[]): void
  onAnnounce(text: string): void
  /** Enter (stage / unstage) or Delete (discard) in the editor. */
  onKey(key: 'primary' | 'discard'): void
  /** A changed line's own + / − button: stage or unstage these lines (raw indices). */
  onLineButton(raws: number[]): void
}

/** What the per-line button does: + stages (unstaged diff), − unstages (staged diff). */
export type LineButton = 'stage' | 'unstage' | null

/** Monaco reads `\r` as a line break, which would shift every line after it. */
const display = (text: string) => text.replace(/\r$/, '').replace(/\r/g, '␍')

export class DiffEditors {
  private editors: Editor[] = []
  private docs: EditorDoc[] = []
  private doc: DiffDoc | null = null
  private disposables: Monaco.IDisposable[] = []
  private zoneIds: string[][] = []
  private changeDecos: Monaco.editor.IEditorDecorationsCollection[] = []
  private tokenDecos: Monaco.editor.IEditorDecorationsCollection[] = []
  private targetDecos: Monaco.editor.IEditorDecorationsCollection[] = []
  private buttonDecos: Monaco.editor.IEditorDecorationsCollection[] = []
  private lineButton: LineButton = null
  private tokenWindow: [number, number][] = []
  private tokens = new Map<string, TokenSpan[][]>()
  private languages: string[] = []
  private lastFocused = 0
  /**
   * Sides whose cursor counts as a selected line: the one clicked or tabbed into (Ctrl+click
   * on the other side adds it). Empty until the user does something, so the cursor a new
   * diff starts with selects nothing.
   */
  private activeSides = new Set<number>()
  /** How each side's selection was last changed ('keyboard', 'mouse', ...). */
  private selectionSource: string[] = []
  private targets: number[] = []
  private syncing = false
  private disposed = false
  private themeObserver: MutationObserver

  constructor(
    private m: M,
    private host: HTMLElement,
    private split: boolean,
    wrap: boolean,
    private interactive: boolean,
    private cb: DiffEditorsCallbacks,
    lineButton: LineButton = null
  ) {
    this.lineButton = interactive ? lineButton : null
    const { monaco } = m
    const count = split ? 2 : 1
    for (let i = 0; i < count; i++) {
      const el = document.createElement('div')
      el.className = 'md-side'
      host.appendChild(el)
      const model = monaco.editor.createModel('', 'plaintext')
      const left = split && i === 0
      const editor = monaco.editor.create(el, {
        model,
        readOnly: true,
        domReadOnly: true,
        automaticLayout: true,
        fontFamily: getComputedStyle(host).getPropertyValue('--mono').trim() || 'monospace',
        fontSize: 12,
        lineHeight: LINE_HEIGHT,
        minimap: { enabled: false },
        folding: false,
        glyphMargin: !!this.lineButton,
        lineDecorationsWidth: 14,
        scrollBeyondLastLine: false,
        contextmenu: false,
        links: false,
        occurrencesHighlight: 'off',
        selectionHighlight: false,
        renderLineHighlight: 'line',
        renderLineHighlightOnlyWhenFocus: true,
        matchBrackets: 'never',
        bracketPairColorization: { enabled: false },
        guides: { indentation: false },
        stickyScroll: { enabled: false },
        unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
        multiCursorModifier: 'ctrlCmd',
        wordWrap: split ? 'off' : wrap ? 'on' : 'off',
        overviewRulerLanes: left ? 0 : 2,
        hideCursorInOverviewRuler: true,
        overviewRulerBorder: false,
        fixedOverflowWidgets: true,
        scrollbar: {
          vertical: left ? 'hidden' : 'auto',
          verticalScrollbarSize: left ? 0 : 12,
          horizontalScrollbarSize: 12,
          alwaysConsumeMouseWheel: false
        },
        ariaLabel: this.ariaLabel(i)
      })
      // Before Monaco handles the press (and focuses the editor): which sides the selection is on.
      const onPress = (e: MouseEvent) => {
        if (e.button !== 0) return
        if (e.ctrlKey || e.metaKey || e.shiftKey) this.activeSides.add(i)
        else {
          this.activeSides = new Set([i])
          // A plain click starts a new selection: drop the other side's.
          const other = this.editors[1 - i]
          const p = other?.getPosition()
          if (other && p) other.setPosition(p)
        }
      }
      el.addEventListener('mousedown', onPress, true)
      this.disposables.push({ dispose: () => el.removeEventListener('mousedown', onPress, true) })
      this.editors.push(editor)
      this.zoneIds.push([])
      this.changeDecos.push(editor.createDecorationsCollection())
      this.tokenDecos.push(editor.createDecorationsCollection())
      this.targetDecos.push(editor.createDecorationsCollection())
      this.buttonDecos.push(editor.createDecorationsCollection())
      this.tokenWindow.push([0, -1])

      this.disposables.push(
        editor.onDidScrollChange((e) => {
          el.style.setProperty('--md-sl', `${e.scrollLeft}px`)
          if (e.scrollTopChanged) {
            if (split && !this.syncing) {
              this.syncing = true
              this.editors[1 - i]?.setScrollTop(e.scrollTop)
              this.syncing = false
            }
            this.updateTokens(i)
          }
        }),
        editor.onDidLayoutChange((l) => {
          el.style.setProperty('--md-w', `${l.contentWidth}px`)
          this.updateTokens(i)
        }),
        editor.onDidFocusEditorText(() => {
          this.lastFocused = i
          // Tabbing in (a click has already set this).
          if (!this.activeSides.has(i)) this.activeSides = new Set([i])
          this.updateTargets()
        }),
        editor.onDidChangeCursorSelection((e) => {
          this.selectionSource[i] = e.source
          this.updateTargets()
          if (e.source !== 'api' && editor.hasTextFocus()) this.announce(i)
        }),
        editor.onKeyDown((e) => this.onKeyDown(i, e)),
        editor.onMouseDown((e) => {
          if (!this.lineButton || e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !e.event.leftButton) return
          const l = this.docs[i]?.lines[(e.target.position?.lineNumber ?? 0) - 1]
          if (!l || l.kind === 'ctx') return
          e.event.preventDefault()
          e.event.stopPropagation()
          // A line inside the selection acts for the whole selection; any other just for itself.
          const raws = this.targets.length > 1 && this.targets.includes(l.raw) ? this.targets : [l.raw]
          this.cb.onLineButton(raws)
        })
      )
    }
    this.themeObserver = new MutationObserver(() => this.paintChanges())
    this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  }

  private ariaLabel(i: number): string {
    const side = this.split ? (i === 0 ? 'Before the change' : 'After the change') : 'Changes'
    return this.interactive
      ? `${side}. Select changed lines, then Enter to stage or unstage them, Delete to discard. N and P go to the next and previous hunk.`
      : `${side}, read-only. N and P go to the next and previous hunk.`
  }

  setDoc(doc: DiffDoc): void {
    if (this.disposed || doc === this.doc) return
    const prev = this.doc
    // The same file again (after staging some lines, say): stay where you were.
    const sameFiles =
      prev && prev.files.length === doc.files.length && prev.files.every((f, i) => f.path === doc.files[i].path)
    const scrollTop = sameFiles ? this.editors[this.editors.length - 1].getScrollTop() : 0

    this.doc = doc
    this.docs = this.split ? [doc.left, doc.right] : [doc.inline]
    this.tokens.clear()
    this.languages = doc.files.map((f) => this.m.languageOf(f.path))
    this.activeSides = new Set()
    this.targets = []

    const slots: ZoneSlot[] = []
    this.editors.forEach((editor, i) => {
      const ed = this.docs[i]
      const { labels, width } = lineLabels(ed.lines, this.split ? (i === 0 ? 'old' : 'new') : 'inline')
      editor.updateOptions({
        lineNumbers: (n) => labels[n - 1] ?? '',
        lineNumbersMinChars: width + 1
      })
      editor.getModel()!.setValue(ed.lines.map((l) => display(l.text)).join('\n'))

      editor.changeViewZones((acc) => {
        for (const id of this.zoneIds[i]) acc.removeZone(id)
        this.zoneIds[i] = ed.zones.map((z, k) => {
          const node = document.createElement('div')
          node.className = `md-zone md-zone-${z.kind}`
          if (z.kind !== 'filler') slots.push({ key: `${i}:${k}`, node, zone: z, editor: i })
          return acc.addZone({
            afterLineNumber: z.after,
            heightInPx: zoneHeight(z, doc),
            domNode: node,
            ordinal: k,
            suppressMouseDown: true
          })
        })
      })
      this.tokenWindow[i] = [0, -1]
      this.tokenDecos[i].clear()
      this.targetDecos[i].clear()
      this.buttonDecos[i].clear()
    })
    this.paintChanges()
    this.cb.onZones(slots)
    this.cb.onTargets([])
    for (const editor of this.editors) editor.setScrollTop(scrollTop)
    this.editors.forEach((_, i) => this.updateTokens(i, true))
  }

  setWrap(wrap: boolean): void {
    if (!this.split) this.editors[0]?.updateOptions({ wordWrap: wrap ? 'on' : 'off' })
  }

  /** Scroll to a file's header. */
  revealFile(file: number): void {
    const doc = this.doc
    if (!doc) return
    this.editors.forEach((editor, i) => {
      const zones = this.docs[i].zones
      const k = zones.findIndex((z) => z.kind === 'file' && z.file === file)
      if (k === -1) return
      const z = zones[k]
      // Top of the zones above line `after + 1`, plus any of them before this one.
      const lines = this.docs[i].lines.length
      let top =
        z.after === 0
          ? 0
          : z.after < lines
            ? editor.getTopForLineNumber(z.after + 1, true)
            : editor.getTopForLineNumber(z.after) + LINE_HEIGHT
      for (let j = 0; j < k; j++) if (zones[j].after === z.after) top += zoneHeight(zones[j], doc)
      if (i === this.editors.length - 1) editor.setScrollTop(top)
      const line = Math.min(z.after + 1, Math.max(1, this.docs[i].lines.length))
      editor.setPosition({ lineNumber: line, column: 1 })
    })
    this.focus()
  }

  focus(): void {
    this.editors[this.lastFocused]?.focus()
  }

  dispose(): void {
    this.disposed = true
    this.themeObserver.disconnect()
    for (const d of this.disposables) d.dispose()
    for (const e of this.editors) {
      const model = e.getModel()
      e.dispose()
      model?.dispose()
    }
    this.host.replaceChildren()
  }

  // ---- Decorations ----

  private paintChanges(): void {
    if (!this.doc) return
    const { Range, editor: ed } = this.m.monaco
    const colors = this.m.changeColors()
    this.editors.forEach((_, i) => {
      const decos: Monaco.editor.IModelDeltaDecoration[] = []
      this.docs[i].lines.forEach((l, k) => {
        const n = k + 1
        if (l.kind !== 'ctx') {
          decos.push({
            range: new Range(n, 1, n, 1),
            options: {
              isWholeLine: true,
              className: l.kind === 'add' ? 'md-add' : 'md-del',
              linesDecorationsClassName: l.kind === 'add' ? 'md-sign md-sign-add' : 'md-sign md-sign-del',
              marginClassName: l.kind === 'add' ? 'md-margin-add' : 'md-margin-del',
              overviewRuler: {
                color: l.kind === 'add' ? colors.add : colors.del,
                position: ed.OverviewRulerLane.Full
              }
            }
          })
        }
        for (const [a, b] of l.words ?? []) {
          decos.push({
            range: new Range(n, a + 1, n, b + 1),
            options: { inlineClassName: l.kind === 'add' ? 'md-word-add' : 'md-word-del' }
          })
        }
        if (l.noEol) {
          decos.push({
            range: new Range(n, Number.MAX_SAFE_INTEGER, n, Number.MAX_SAFE_INTEGER),
            options: { after: { content: '  No newline at end of file', inlineClassName: 'md-noeol' } }
          })
        }
      })
      this.changeDecos[i].set(decos)
      this.paintButtons(i)
    })
  }

  /** The + / − button in the glyph margin of every changed line. */
  private paintButtons(i: number): void {
    if (!this.lineButton) return
    const { Range } = this.m.monaco
    const stage = this.lineButton === 'stage'
    const decos: Monaco.editor.IModelDeltaDecoration[] = []
    this.docs[i].lines.forEach((l, k) => {
      if (l.kind === 'ctx') return
      const what = l.kind === 'add' ? 'this added line' : 'this removed line'
      decos.push({
        range: new Range(k + 1, 1, k + 1, 1),
        options: {
          glyphMarginClassName: `md-line-btn ${stage ? 'md-line-stage' : 'md-line-unstage'}`,
          glyphMarginHoverMessage: { value: `${stage ? 'Stage' : 'Unstage'} ${what}${this.targets.length > 1 && this.targets.includes(l.raw) ? ` (with the ${this.targets.length} selected)` : ''}` }
        }
      })
    })
    this.buttonDecos[i].set(decos)
  }

  private tokensFor(l: DocLine): TokenSpan[] | null {
    const f = this.doc!.files[l.file]
    // Whole files highlight correctly (a hunk can start inside a comment); very long ones are
    // too slow to tokenize at once, so they use only the lines in the diff.
    const whole = !!f.fullOld && !!f.fullNew && f.fullOld.length + f.fullNew.length <= MAX_WHOLE_LINES
    const index = whole ? (l.side === 'old' ? l.oldNo! : l.newNo!) - 1 : l.sideIndex
    if (index < 0) return null
    const key = `${l.file}:${l.side}`
    let spans = this.tokens.get(key)
    if (!spans) {
      const lang = this.languages[l.file]
      if (lang === 'plaintext') return null
      if (!this.m.isLanguageLoaded(lang)) {
        void this.m.loadLanguage(lang).then(() => {
          if (!this.disposed) this.editors.forEach((_, i) => this.updateTokens(i, true))
        })
        return null
      }
      const text = whole ? (l.side === 'old' ? f.fullOld! : f.fullNew!) : l.side === 'old' ? f.oldText : f.newText
      spans = this.m.tokenizeLines(text, lang)
      this.tokens.set(key, spans)
    }
    return spans[index] ?? null
  }

  /** Syntax colors for the lines around the visible ones (decorating every line of a big diff is slow). */
  private updateTokens(i: number, force = false): void {
    const editor = this.editors[i]
    const lines = this.docs[i]?.lines
    if (!editor || !lines || this.disposed) return
    const ranges = editor.getVisibleRanges()
    if (ranges.length === 0) return
    const from = ranges[0].startLineNumber
    const to = ranges[ranges.length - 1].endLineNumber
    const [wf, wt] = this.tokenWindow[i]
    if (!force && from >= wf && to <= wt) return
    const a = Math.max(1, from - TOKEN_MARGIN)
    const b = Math.min(lines.length, to + TOKEN_MARGIN)
    const { Range } = this.m.monaco
    const decos: Monaco.editor.IModelDeltaDecoration[] = []
    for (let n = a; n <= b; n++) {
      const spans = this.tokensFor(lines[n - 1])
      if (spans) for (const [s, e, cls] of spans) decos.push({ range: new Range(n, s + 1, n, e + 1), options: { inlineClassName: cls } })
    }
    this.tokenDecos[i].set(decos)
    this.tokenWindow[i] = [a, b]
  }

  // ---- Selection → lines to stage ----

  private updateTargets(): void {
    const { Range } = this.m.monaco
    const all = new Set<number>()
    this.editors.forEach((editor, i) => {
      const keyboard = this.selectionSource[i] === 'keyboard'
      const spans = (editor.getSelections() ?? [])
        .filter((s) => !s.isEmpty() || this.activeSides.has(i))
        .map((s) => ({
          startLine: s.startLineNumber,
          startColumn: s.startColumn,
          endLine: s.endLineNumber,
          endColumn: s.endColumn,
          includeEnd: keyboard
        }))
      for (const raw of selectedChanges(this.docs[i]?.lines ?? [], spans)) all.add(raw)
    })
    const targets = [...all].sort((a, b) => a - b)
    if (targets.join() === this.targets.join()) return
    this.targets = targets
    this.editors.forEach((_, i) => {
      const decos: Monaco.editor.IModelDeltaDecoration[] = []
      this.docs[i].lines.forEach((l, k) => {
        if (l.kind !== 'ctx' && all.has(l.raw)) {
          decos.push({ range: new Range(k + 1, 1, k + 1, 1), options: { isWholeLine: true, className: 'md-target', marginClassName: 'md-target-margin' } })
        }
      })
      this.targetDecos[i].set(decos)
      this.paintButtons(i)
    })
    this.cb.onTargets(targets)
  }

  private announce(i: number): void {
    const editor = this.editors[i]
    const sel = editor.getSelection()
    if (!sel) return
    if (!sel.isEmpty()) {
      if (this.interactive) this.cb.onAnnounce(`${this.targets.length} changed line${this.targets.length === 1 ? '' : 's'} selected`)
      return
    }
    const l = this.docs[i].lines[sel.positionLineNumber - 1]
    if (!l) return
    this.cb.onAnnounce(l.kind === 'add' ? `Added, line ${l.newNo}` : l.kind === 'del' ? `Removed, line ${l.oldNo}` : `Unchanged, line ${l.newNo}`)
  }

  // ---- Keys ----

  private onKeyDown(i: number, e: Monaco.IKeyboardEvent): void {
    const ev = e.browserEvent
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return
    let handled = true
    if (ev.key === 'Enter' && this.interactive) this.cb.onKey('primary')
    else if ((ev.key === 'Delete' || ev.key === 'Backspace') && this.interactive) this.cb.onKey('discard')
    else if (ev.key === 'n' || ev.key === 'p' || ev.key === 'N' || ev.key === 'P') this.jumpHunk(i, ev.key.toLowerCase() === 'n' ? 1 : -1)
    else handled = false
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  private jumpHunk(i: number, dir: 1 | -1): void {
    const editor = this.editors[i]
    const line = editor.getPosition()?.lineNumber ?? 1
    // First line of each hunk.
    const starts = this.docs[i].zones.filter((z) => z.kind === 'hunk').map((z) => z.after + 1)
    let target: number | undefined
    if (dir === 1) target = starts.find((s) => s > line)
    else {
      const current = starts.findLast((s) => s <= line) ?? 0
      target = starts.findLast((s) => s < current) ?? (current && current < line ? current : undefined)
    }
    if (target === undefined) {
      this.cb.onAnnounce(dir === 1 ? 'No more hunks' : 'No earlier hunks')
      return
    }
    // Land on the first change of the hunk, which is what you want to stage.
    const lines = this.docs[i].lines
    let first = target
    while (first <= lines.length && lines[first - 1].kind === 'ctx' && lines[first - 1].hunk === lines[target - 1]?.hunk) first++
    if (first > lines.length || lines[first - 1].hunk !== lines[target - 1]?.hunk) first = target
    editor.setPosition({ lineNumber: first, column: 1 })
    editor.revealLineNearTop(first)
    const hunk = lines[first - 1]?.hunk ?? -1
    const h = this.doc?.hunks[hunk]
    if (h) this.cb.onAnnounce(`Hunk ${hunk + 1} of ${this.doc!.hunks.length}: ${h.header.replace(/^@@[^@]*@@\s*/, '') || this.doc!.files[h.file].title}`)
  }
}
