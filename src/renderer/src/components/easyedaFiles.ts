// Which files the EasyEDA viewer shows (kept apart so the diff can ask without loading the viewer).
// Pro files by their names; Standard documents are .json, so by what they hold.

/** EasyEDA Pro: a project, or a loose sheet, board, symbol or footprint. */
export const isEasyedaPro = (path: string) => /\.(epro|esch|epcb|esym|efoo)$/i.test(path)

/** EasyEDA Standard's shape strings: a type, then fields joined by "~" ("TRACK~1~2~GND~…"). */
const SHAPE = /"(?:TRACK|VIA|PAD|COPPERAREA|SOLIDREGION|SVGNODE|LIB|W|PL|PG|N|J|F|O)~[^"~]*~[^"~]*~/

/** Text from an EasyEDA Standard document: its start (type and editor), or its shapes. */
export function looksLikeEasyedaJson(text: string | null | undefined): boolean {
  if (!text) return false
  const head = text.slice(0, 2000)
  if (/"docType"\s*:\s*"?[1-5]"?/.test(head) && head.includes('"editorVersion"')) return true
  return SHAPE.test(head)
}

/** A line of an EasyEDA Pro sheet, board, symbol or footprint: a JSON array led by a record type. */
const PRO_LINE = /^\s*\["[A-Z][A-Z_]*",/

/**
 * Shown by the EasyEDA viewer, going by its name and what it holds (other programs use these
 * extensions too: zsh's .epro files are C). `texts` are lines of it; `binary`: Git sees it as binary.
 * - .epro: a project is a zip, so binary (a text .epro isn't EasyEDA's).
 * - .esch, .epcb, .esym, .efoo: lines that are JSON arrays.
 * - .json: an EasyEDA Standard document's start or shapes.
 */
export function isEasyeda(path: string, texts: readonly (string | null | undefined)[] = [], binary?: boolean): boolean {
  if (/\.epro$/i.test(path)) return binary !== false
  if (isEasyedaPro(path)) {
    if (binary) return false
    let seen = false
    for (const t of texts) {
      if (t === null || t === undefined || !t.trim()) continue
      seen = true
      if (PRO_LINE.test(t)) return true
    }
    // Nothing to go by (e.g. a conflict without text): trust the name.
    return !seen
  }
  if (!/\.json$/i.test(path)) return false
  for (const t of texts) if (looksLikeEasyedaJson(t)) return true
  return false
}

/** Board or schematic, before the file is read (a project or .json could hold either). */
export const easyedaBoardByName = (path: string) => /\.(epcb|efoo)$/i.test(path)
