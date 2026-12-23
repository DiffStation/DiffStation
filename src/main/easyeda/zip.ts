// Just enough of the zip format to read an EasyEDA Pro project (.epro): the central directory, and
// entries that are stored or deflated. No encryption, no zip64 (projects are far below 4 GB).
import { inflateRawSync } from 'node:zlib'

export interface ZipEntry {
  name: string
  size: number
  read(): Buffer
}

/** Largest entry unpacked (a project's sheets and boards are a few MB at most). */
const MAX_ENTRY = 200 * 1024 * 1024

export function readZip(buf: Buffer): Map<string, ZipEntry> {
  // The end-of-central-directory record: within the last 64 KB (+ its 22 bytes).
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('Not a zip archive.')
  const count = buf.readUInt16LE(eocd + 10)
  let at = buf.readUInt32LE(eocd + 16)
  const out = new Map<string, ZipEntry>()
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) throw new Error('The zip archive is damaged.')
    const flags = buf.readUInt16LE(at + 8)
    const method = buf.readUInt16LE(at + 10)
    const packed = buf.readUInt32LE(at + 20)
    const size = buf.readUInt32LE(at + 24)
    const nameLen = buf.readUInt16LE(at + 28)
    const extraLen = buf.readUInt16LE(at + 30)
    const commentLen = buf.readUInt16LE(at + 32)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen)
    at += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) continue
    out.set(name, {
      name,
      size,
      read() {
        if (flags & 1) throw new Error(`${name} is encrypted.`)
        if (size > MAX_ENTRY) throw new Error(`${name} is too large.`)
        if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new Error('The zip archive is damaged.')
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
        const data = buf.subarray(start, start + packed)
        if (method === 0) return Buffer.from(data)
        if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_ENTRY })
        throw new Error(`${name} is packed in a way DiffStation can’t read (method ${method}).`)
      }
    })
  }
  return out
}
