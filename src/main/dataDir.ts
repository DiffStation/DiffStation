// The folder the app keeps its own files in (repositories.json, settings.json).
// No Electron import: the browser preview server sets a different folder.
import { promises as fs } from 'node:fs'
import { join } from 'node:path'

let dataDir: string | null = null

/** Must be called before anything reads or writes the app's files. */
export function setDataDir(dir: string): void {
  dataDir = dir
}

export function dataPath(file: string): string {
  if (!dataDir) throw new Error('setDataDir() was not called')
  return join(dataDir, file)
}

/** Write a JSON file in the data folder via a temporary file, so a crash never leaves it half-written. */
export async function writeDataFile(file: string, value: unknown): Promise<void> {
  const target = dataPath(file)
  await fs.mkdir(dataDir!, { recursive: true })
  const temp = `${target}.${process.pid}.tmp`
  await fs.writeFile(temp, JSON.stringify(value, null, 2))
  await fs.rename(temp, target)
}
