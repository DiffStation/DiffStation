import { useMemo } from 'react'
import { repoHost, type RepoHost } from './githubHosts'
import { useStore } from './store'

/** The current repository's host (kind and host name), stable between renders. */
export function useRepoHost(): RepoHost {
  const kind = useStore((s) => repoHost(s.remotes).kind)
  const host = useStore((s) => repoHost(s.remotes).host)
  return useMemo(() => ({ kind, host }), [kind, host])
}
