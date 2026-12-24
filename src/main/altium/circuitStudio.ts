// Circuit Studio boards (.CSPcbDoc) are Altium binary boards with a twist: each section of the
// compound file is named by a fixed 30-digit hex code instead of its Altium name (Board6, Tracks6…).
// The records inside are the same, so renaming the sections back turns the file into a .PcbDoc that
// altiumts reads. The codes below were worked out from the contents of real Circuit Studio boards;
// sections not listed here keep their code, and altiumts leaves them alone. Two habits of Circuit
// Studio's writer are put right on the way (see repair below).
//
// Speed: renaming takes ~50 ms and parsing ~0.5 s on a 9 MB board; drawing its layers in altiumts
// takes ~4 s more. That's slow but accepted for now (Dec 2026); a large .PcbDoc is just as slow, so
// any speed-up belongs in drawAltium / altiumts, not here.
import * as CFB from 'cfb'

const SECTIONS: Record<string, string> = {
  '88857D7F1DF64F7BBB61848C965636': 'Board6',
  '00C595EB90524FFC8C3BD9670020A2': 'Arcs6',
  '47D69BC5107A4B8DB8DAA23E39C238': 'Pads6',
  'CA5F5989BCDB404DA70A9D1D3D5758': 'Vias6',
  '530C20C225354B858B2578CAB8C08D': 'Tracks6',
  '349ABBB211DB4F5B8AE41B1B49555A': 'Texts6',
  '4E83BDC3253747F08E9006D7F57020': 'Fills6',
  'FFDDC21382BB42FE8A7D0C328D272C': 'Regions6',
  'D5F54B536E124FB89E2D51B1121508': 'ShapeBasedRegions6',
  '8957CF30F167408D9D263D23FE7C89': 'BoardRegions',
  '1849D9B5512D452A93EABF4E40B122': 'ComponentBodies6',
  'B6AD30D75241498BA2536EBF001752': 'ShapeBasedComponentBodies6',
  '465416896A15486999A39C643935D2': 'Components6',
  'D95A0DA2FE9047779A5194C127F30B': 'Nets6',
  '847EFBF87A5149B1AA326A52AD6357': 'Classes6',
  '48B2FA96DB7546818752B34373D6C6': 'Rules6',
  'D7038392280E4E229B9D9B5426B295': 'Polygons6',
  '16C81DBC13C447FF8B42A426677F3C': 'Dimensions6',
  '95E730894F004EA9B05FF9934E0F1E': 'DifferentialPairs6',
  '87FBF0C5BC194B909FF42199450A76': 'WideStrings6',
  'C0F7599ECC6A4D648DF5BB557679AF': 'Models',
  '709EE82AE37A4E7EB4258B74A836FA': 'UniqueIDPrimitiveInformation',
  '7C455E506D9843158FBA8FD506C4F2': 'EmbeddedFonts6',
  'B463A78DDCE54D2B9ED883EC13D0B5': 'FileVersionInfo',
  '36BE63E8E938444AB1F58E542A7C2A': 'DesignRuleCheckerOptions',
  '8BCC1DDE92B0488996CC87F534AA84': 'PinSwapOptions',
  'D3A68FE49F024FC29629FEDDBB0AF6': 'AdvancedPlacerOptions'
}

const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0
const put32 = (b: Uint8Array, at: number, v: number) => {
  b[at] = v & 255
  b[at + 1] = (v >>> 8) & 255
  b[at + 2] = (v >>> 16) & 255
  b[at + 3] = (v >>> 24) & 255
}
const join = (chunks: Uint8Array[]) => {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const c of chunks) out.set(c, (at += c.length) - c.length)
  return out
}

/** Entries are (index, byte length, UTF-16 text ending in a 0); an empty string is written as
 * length 2 with no bytes after it. altiumts reads that, except when an empty string is the very last
 * entry: it then thinks the two missing bytes run past the end. Length 0 means the same to it and
 * doesn't trip that check, so empty strings are given length 0. */
function repairWideStrings(data: Uint8Array): Uint8Array {
  const out = data.slice()
  let at = 0
  while (at + 8 <= out.length) {
    const length = u32(out, at + 4)
    if (length <= 2) {
      put32(out, at + 4, 0)
      at += 8
      continue
    }
    if (at + 8 + length > out.length) return data // not what we expect: leave it to altiumts
    at += 8 + length
  }
  return at === out.length ? out : data
}

/** Entries are (byte length, "|KEY=value|…" text). Circuit Studio sometimes leaves the first "|" out. */
function repairRecords(data: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = []
  let at = 0
  let changed = false
  while (at + 4 <= data.length) {
    const length = u32(data, at)
    if (!length || at + 4 + length > data.length) return data
    const text = data.subarray(at + 4, at + 4 + length)
    if (text[0] !== 0x7c && text[0] >= 0x41 && text[0] <= 0x5a) {
      const head = new Uint8Array(5)
      put32(head, 0, length + 1)
      head[4] = 0x7c
      chunks.push(head, text)
      changed = true
    } else chunks.push(data.subarray(at, at + 4 + length))
    at += 4 + length
  }
  return changed && at === data.length ? join(chunks) : data
}

const REPAIRS: Record<string, (data: Uint8Array) => Uint8Array> = {
  WideStrings6: repairWideStrings,
  Polygons6: repairRecords
}

/** A Circuit Studio file's bytes with its sections renamed to Altium's, or null if it isn't one. */
export function fromCircuitStudio(bytes: Uint8Array): Uint8Array | null {
  let file: CFB.CFB$Container
  try {
    file = CFB.read(bytes, { type: 'buffer' })
  } catch {
    return null
  }
  const out = CFB.utils.cfb_new()
  let renamed = 0
  file.FullPaths.forEach((full, i) => {
    const entry = file.FileIndex[i]
    if (entry.type !== 2) return // streams only; storages come with them
    const parts = full.split('/').slice(1) // drop the root entry's name
    const name = SECTIONS[parts[0].toUpperCase()]
    if (name && parts.length > 1) {
      parts[0] = name
      renamed++
    }
    const raw = entry.content ?? [] // cfb may give a plain array, or nothing for an empty stream
    let content = raw instanceof Uint8Array ? raw : Uint8Array.from(raw)
    if (parts[1] === 'Data' && REPAIRS[parts[0]]) content = REPAIRS[parts[0]](content)
    CFB.utils.cfb_add(out, '/' + parts.join('/'), content)
  })
  if (!renamed) return null
  return new Uint8Array(CFB.write(out, { type: 'buffer' }) as Uint8Array)
}
