// Drag a branch (sidebar row or History label) onto another to merge, rebase, fast-forward or compare.
import { useEffect, useState, type DragEvent } from 'react'
import type { Branch, BranchRef, BranchRelation } from '../../../shared/api'
import { useStore } from '../store'
import { ContextMenu, type MenuItem } from './ContextMenu'

const MIME = 'application/x-diffstation-branch'
/** The branch being dragged (drop targets can't read the drag data until the drop). */
let dragging: BranchRef | null = null

const same = (a: BranchRef, b: BranchRef) => a.name === b.name && a.remote === b.remote

function clearHighlights(): void {
  document.querySelectorAll('.drop-over').forEach((el) => el.classList.remove('drop-over'))
  document.body.classList.remove('dragging-branch')
}

/** Props that make an element drag this branch. */
export function dragBranch(b: BranchRef) {
  return {
    draggable: true,
    onDragStart: (e: DragEvent<HTMLElement>) => {
      dragging = { name: b.name, remote: b.remote }
      e.dataTransfer.setData(MIME, JSON.stringify(dragging))
      e.dataTransfer.setData('text/plain', b.name)
      e.dataTransfer.effectAllowed = 'move'
      // Dragging a label inside a commit row: the row isn't dragged too.
      e.stopPropagation()
      document.body.classList.add('dragging-branch')
    },
    onDragEnd: () => {
      dragging = null
      clearHighlights()
    }
  }
}

/** Props that make an element a drop target for branches: dropping opens the drop menu. */
export function dropOnBranch(target: BranchRef) {
  const accepts = (e: DragEvent<HTMLElement>) => !!dragging && !same(dragging, target) && e.dataTransfer.types.includes(MIME)
  return {
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!accepts(e)) return
      e.preventDefault()
      // The innermost target wins (a label inside a commit row).
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      if (!e.currentTarget.classList.contains('drop-over')) {
        document.querySelectorAll('.drop-over').forEach((el) => el.classList.remove('drop-over'))
        e.currentTarget.classList.add('drop-over')
      }
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      // Leaving for a child element is not leaving.
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.classList.remove('drop-over')
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      let source: BranchRef | null = dragging
      try {
        const data = JSON.parse(e.dataTransfer.getData(MIME) || 'null')
        if (data && typeof data.name === 'string') source = { name: data.name, remote: data.remote === true }
      } catch {
        // Not ours: keep `dragging`.
      }
      if (!source || same(source, target)) return
      e.preventDefault()
      e.stopPropagation()
      dragging = null
      clearHighlights()
      useStore.getState().openDrop(source, target, e.clientX, e.clientY)
    }
  }
}

/** The menu shown where a branch was dropped. */
export function BranchDropMenu() {
  const drop = useStore((s) => s.drop)
  const branches = useStore((s) => s.branches)
  const status = useStore((s) => s.status)
  const busy = useStore((s) => s.busy)
  const repoId = useStore((s) => s.repoId)
  const { closeDrop, mergeBranch, openBranchDialog, openCompare, checkoutBranch, fastForwardBranch } = useStore.getState()
  // Commits only on the target (onlyA) and only on the dragged branch (onlyB).
  const [relation, setRelation] = useState<BranchRelation | null>(null)
  const [relationError, setRelationError] = useState<string | null>(null)

  useEffect(() => {
    setRelation(null)
    setRelationError(null)
    if (!drop || !repoId) return
    let live = true
    window.api.branchRelation(repoId, drop.target, drop.source).then(
      (r) => live && setRelation(r),
      (e) => live && setRelationError(e instanceof Error ? e.message : String(e))
    )
    return () => {
      live = false
    }
  }, [drop, repoId])

  if (!drop) return null
  const find = (r: BranchRef): Branch | undefined => branches.find((b) => b.name === r.name && b.remote === r.remote)
  const S = find(drop.source)
  const T = find(drop.target)
  if (!S || !T) return null

  const blocked = status?.operation
    ? `Finish the ${status.operation.kind} first`
    : status?.files.some((f) => f.conflicted)
      ? 'Resolve conflicts first'
      : null
  const cannot = busy ? 'Wait for the current action to finish' : blocked
  const items: MenuItem[] = []

  // What merging S into T / fast-forwarding T would bring, once known.
  const nothingNew = relation && relation.onlyB === 0 ? `${T.name} already has everything on ${S.name}` : null
  const mergeItem = (into: string, from: string, hint: string | null): MenuItem => ({
    label: `Merge ${from} into ${into}`,
    hint: cannot ?? hint ?? undefined,
    disabled: !!cannot || !!hint,
    onSelect: () => void mergeBranch(from)
  })
  const fastForward = (): MenuItem => {
    const hint = relationError
      ? relationError
      : !relation
        ? 'Checking…'
        : relation.onlyA > 0
          ? `${T.name} has ${relation.onlyA} commit${relation.onlyA === 1 ? '' : 's'} that ${S.name} doesn't`
          : nothingNew
    return {
      label: `Fast-forward ${T.name} to ${S.name}`,
      hint: (busy ? 'Wait for the current action to finish' : null) ?? hint ?? `Moves ${T.name} ahead ${relation!.onlyB} commit${relation!.onlyB === 1 ? '' : 's'} without checking it out`,
      disabled: !!busy || !!hint,
      onSelect: () => relation && void fastForwardBranch(T, S, relation.aSha)
    }
  }
  const switchAndMerge = (): MenuItem => ({
    label: `Switch to ${T.name} and merge ${S.name} into it`,
    hint: cannot ?? nothingNew ?? undefined,
    disabled: !!cannot || !!nothingNew,
    onSelect: async () => {
      await checkoutBranch(T.name, false)
      if (useStore.getState().status?.branch.head === T.name) await mergeBranch(S.name)
    }
  })

  if (T.current) {
    items.push(mergeItem(T.name, S.name, nothingNew), {
      label: `Rebase ${T.name} onto ${S.name}…`,
      hint: cannot ?? undefined,
      disabled: !!cannot,
      onSelect: () => openBranchDialog('rebase', S)
    })
  } else if (S.current) {
    items.push(
      {
        label: `Rebase ${S.name} onto ${T.name}…`,
        hint: cannot ?? undefined,
        disabled: !!cannot,
        onSelect: () => openBranchDialog('rebase', T)
      },
      mergeItem(S.name, T.name, relation && relation.onlyA === 0 ? `${S.name} already has everything on ${T.name}` : null)
    )
    if (!T.remote) items.push(fastForward(), switchAndMerge())
  } else {
    if (!T.remote) items.push(fastForward(), switchAndMerge())
    if (!S.remote) {
      items.push({
        label: `Switch to ${S.name} and rebase it onto ${T.name}…`,
        hint: cannot ?? undefined,
        disabled: !!cannot,
        onSelect: async () => {
          await checkoutBranch(S.name, false)
          if (useStore.getState().status?.branch.head === S.name) openBranchDialog('rebase', T)
        }
      })
    }
  }
  items.push({
    label: `Compare ${S.name} with ${T.name}`,
    separator: true,
    onSelect: () => openCompare(T.name, S.name)
  })

  return <ContextMenu x={drop.x} y={drop.y} label={`Drop ${S.name} on ${T.name}`} onClose={closeDrop} items={items} />
}
