import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'

/**
 * Write `text` into `dir` as `name`, never over a file already there: "name (1).md",
 * "name (2).md", … The name is taken as a file name only (no folders). Returns the path.
 */
export async function saveNew(dir: string, name: unknown, text: string): Promise<string> {
  const safe = (typeof name === 'string' ? basename(name.replace(/\\/g, '/')) : '').replace(/^\.+/, '') || 'download.txt'
  await fs.mkdir(dir, { recursive: true })
  const dot = safe.lastIndexOf('.')
  const stem = dot > 0 ? safe.slice(0, dot) : safe
  const ext = dot > 0 ? safe.slice(dot) : ''
  for (let i = 0; i < 1000; i++) {
    const path = join(dir, i === 0 ? safe : `${stem} (${i})${ext}`)
    try {
      await fs.writeFile(path, text, { flag: 'wx' })
      return path
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
  throw new Error('Too many files with this name in Downloads')
}
