import { useEffect, useState } from 'react'

export type MonacoModule = typeof import('./monaco')
let monacoModule: MonacoModule | null = null
let monacoLoading: Promise<MonacoModule> | null = null

/** Monaco is loaded the first time a diff or the merge editor is shown. */
export function useMonaco(): { module: MonacoModule | null; error: string | null } {
  const [module, setModule] = useState(monacoModule)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (module) return
    monacoLoading ??= import('./monaco').then((m) => (monacoModule = m))
    let live = true
    monacoLoading.then(
      (m) => live && setModule(m),
      (e) => {
        monacoLoading = null
        if (live) setError(String(e?.message ?? e))
      }
    )
    return () => {
      live = false
    }
  }, [module])
  return { module, error }
}
