// Monaco, loaded on first use (it is large): the editor core, Find (Ctrl+F inside a diff) and
// syntax tokenizers for ~80 languages. Not loaded: the language services (TypeScript, CSS,
// JSON, HTML), which would report errors in diff fragments, and Monaco's other features.
//
// Diffs don't use Monaco's own tokenizing of the model: one diff shows several files in several
// languages, so each file's text is tokenized on its own and the colors are applied as
// decorations (see diffEditors). Colors come from CSS (.tk-*), following the app theme. The
// merge editor's models do have a language; the theme's token rules use the same colors.
import * as monaco from 'monaco-editor/editor'
import 'monaco-editor/basic-languages/monaco.contribution'
import 'monaco-editor/features/find/register'
import 'monaco-editor/features/codicon/register'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import { languageFor } from './diffDoc'
import { isHighContrast, isLightTheme, paintedTheme } from './theme'

self.MonacoEnvironment = { getWorker: () => new EditorWorker() }

export { monaco }

// JSON's tokenizer comes with its language service, which isn't loaded: a small one instead.
monaco.languages.register({ id: 'json', extensions: ['.json', '.jsonc', '.json5', '.babelrc', '.eslintrc'], filenames: ['composer.lock'] })
monaco.languages.setMonarchTokensProvider('json', {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'type'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
      [/\b(?:true|false|null)\b/, 'keyword'],
      [/\/\/.*$/, 'comment'],
      [/\/\*/, 'comment', '@comment']
    ],
    comment: [
      [/\*\//, 'comment', '@pop'],
      [/./, 'comment']
    ]
  }
})

// ---- Themes: editor chrome from the app's CSS variables ----

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

/** #rgb / #rrggbb / rgba() → #rrggbb(aa), which Monaco themes need. */
function hex(color: string, alpha?: number): string {
  const ctx = document.createElement('canvas').getContext('2d')!
  ctx.fillStyle = '#000'
  ctx.fillStyle = color
  const c = ctx.fillStyle // "#rrggbb" or "rgba(r, g, b, a)"
  let out = c
  let a = alpha
  const m = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(c)
  if (m) {
    out = '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')
    if (a === undefined && m[4] !== undefined) a = Number(m[4])
  }
  return a === undefined ? out : out + Math.round(a * 255).toString(16).padStart(2, '0')
}

/** Token type prefix → --tk-* color, as tokenClass below maps them for diffs. */
const TOKEN_RULES: [string, string][] = [
  ['comment', 'comment'],
  ['string', 'string'],
  ['attribute.value', 'string'],
  ['string.key', 'type'],
  ['key', 'type'],
  ['regexp', 'regexp'],
  ['number', 'number'],
  ['keyword', 'keyword'],
  ['metatag', 'keyword'],
  ['operator.sql', 'keyword'],
  ['type', 'type'],
  ['attribute.name', 'type'],
  ['predefined', 'type'],
  ['tag', 'tag'],
  ['annotation', 'constant'],
  ['constant', 'constant'],
  ['variable', 'variable'],
  ['variable.predefined', 'constant'],
  ['delimiter', 'plain'],
  ['identifier', 'plain']
]

function defineThemes(): void {
  const painted = paintedTheme()
  const dark = !isLightTheme(painted)
  const hc = isHighContrast(painted)
  const color = (name: string) => hex(cssVar(name === 'plain' ? '--text' : `--tk-${name}`)).slice(1)
  monaco.editor.defineTheme('diffstation', {
    // Monaco's own high-contrast bases add borders around widgets and the current line.
    base: hc ? (dark ? 'hc-black' : 'hc-light') : dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [{ token: '', foreground: color('plain') }, ...TOKEN_RULES.map(([token, c]) => ({ token, foreground: color(c) }))],
    colors: {
      'editor.background': hex(cssVar('--bg')),
      'editor.foreground': hex(cssVar('--text')),
      'editorLineNumber.foreground': hex(cssVar('--faint')),
      'editorLineNumber.activeForeground': hex(cssVar('--muted')),
      'editor.selectionBackground': hex(cssVar('--accent'), hc ? 0.5 : dark ? 0.35 : 0.25),
      'editor.inactiveSelectionBackground': hex(cssVar('--accent'), hc ? 0.3 : dark ? 0.22 : 0.15),
      'editor.lineHighlightBackground': '#00000000',
      ...(hc ? { contrastBorder: hex(cssVar('--line')), contrastActiveBorder: hex(cssVar('--accent')) } : {}),
      'editor.lineHighlightBorder': hex(cssVar('--line')),
      'editorCursor.foreground': hex(cssVar('--accent')),
      'editorOverviewRuler.border': '#00000000',
      'scrollbarSlider.background': hex(cssVar('--hover-line'), 0.5),
      'scrollbarSlider.hoverBackground': hex(cssVar('--hover-line'), 0.8),
      'editorWidget.background': hex(cssVar('--bg-2')),
      'editorWidget.border': hex(cssVar('--line')),
      'input.background': hex(cssVar('--bg')),
      'input.border': hex(cssVar('--line')),
      focusBorder: hex(cssVar('--accent'))
    }
  })
  monaco.editor.setTheme('diffstation')
}

defineThemes()
// theme.ts sets <html data-theme>; follow it.
new MutationObserver(defineThemes).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

/** A CSS color variable as #rrggbb (for Monaco's canvas-painted overview ruler). */
export function cssColor(name: string): string {
  return hex(cssVar(name))
}

/** Colors of the overview ruler marks (not CSS: Monaco paints them on a canvas). */
export function changeColors(): { add: string; del: string } {
  return { add: hex(cssVar('--add')), del: hex(cssVar('--del')) }
}

// ---- Languages and highlighting ----

export function languageOf(path: string): string {
  return languageFor(path, monaco.languages.getLanguages())
}

const loaded = new Map<string, Promise<void>>()
const ready = new Set<string>()

export function isLanguageLoaded(id: string): boolean {
  return ready.has(id)
}

/** Resolves once a language's tokenizer is loaded (they load on demand). */
export function loadLanguage(id: string): Promise<void> {
  let p = loaded.get(id)
  if (!p) {
    p = monaco.editor.colorize('', id, {}).then(
      () => void ready.add(id),
      () => void ready.add(id)
    )
    loaded.set(id, p)
  }
  return p
}

/** A colored span of a line: [start, end, class]. */
export type TokenSpan = [number, number, string]

/** Token type (e.g. "keyword.flow.ts") → CSS class, or '' for plain text. */
function tokenClass(t: string): string {
  if (t.startsWith('comment')) return 'tk-c'
  if (t.startsWith('string.key') || t.startsWith('key.')) return 'tk-t'
  if (t.startsWith('string') || t.startsWith('attribute.value')) return 'tk-s'
  if (t.startsWith('regexp')) return 'tk-r'
  if (t.startsWith('number')) return 'tk-n'
  if (t.startsWith('keyword') || t.startsWith('metatag') || t.startsWith('operator.sql')) return 'tk-k'
  if (t.startsWith('type') || t.startsWith('attribute.name') || t.startsWith('predefined')) return 'tk-t'
  if (t.startsWith('tag')) return 'tk-g'
  if (t.startsWith('annotation') || t.startsWith('constant') || t.startsWith('variable.predefined')) return 'tk-a'
  if (t.startsWith('variable')) return 'tk-v'
  return ''
}

/** Highlighting of some lines of text in a language, as colored spans per line. */
export function tokenizeLines(lines: string[], language: string): TokenSpan[][] {
  if (language === 'plaintext' || lines.length === 0) return lines.map(() => [])
  let tokens: monaco.Token[][]
  try {
    tokens = monaco.editor.tokenize(lines.join('\n'), language)
  } catch {
    return lines.map(() => [])
  }
  return lines.map((text, i) => {
    const line = tokens[i] ?? []
    const out: TokenSpan[] = []
    for (let k = 0; k < line.length; k++) {
      const cls = tokenClass(line[k].type)
      if (!cls) continue
      const end = k + 1 < line.length ? line[k + 1].offset : text.length
      if (end > line[k].offset) out.push([line[k].offset, end, cls])
    }
    return out
  })
}
