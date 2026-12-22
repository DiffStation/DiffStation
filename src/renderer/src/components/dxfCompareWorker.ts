// Compares two versions of a DXF drawing off the main thread, for the drawing diff (DxfDiff).
import { compareDxf, type CompareResult } from './dxfCompare'

self.onmessage = async (e: MessageEvent<{ before: Blob; after: Blob }>) => {
  let reply: CompareResult
  try {
    const [before, after] = await Promise.all([e.data.before.text(), e.data.after.text()])
    reply = { ok: true, result: compareDxf(before, after) }
  } catch (err) {
    reply = { ok: false, message: (err as Error)?.message ?? String(err) }
  }
  self.postMessage(reply)
}
