import { useCallback, useLayoutEffect, useRef, useState } from 'react'

/**
 * A drag handle between two panes. Put it as the last child of the container: it resizes the
 * container's first child (the pane before it), and sits on that pane's edge.
 *   grid  - the container is a two-column grid: sets its columns
 *   width - sets the first pane's width (a flex row, e.g. the sidebar)
 *   height - sets the first pane's height (a flex column, e.g. the unstaged list)
 * Drag with the mouse, or focus it and use the arrow keys; double-click to go back to the
 * default. Sizes are remembered per handle.
 */
export interface SplitterProps {
  /** Remembers the size under this name. */
  id: string
  kind: 'grid' | 'width' | 'height'
  /** Smallest size of the first pane, in pixels. */
  min: number
  /** Space always left for what comes after it. */
  minRest: number
  /** For screen readers, e.g. "Resize the sidebar". */
  label: string
  /** Which pane it sizes: the container's first child (default), or the one just before the handle
   *  (a panel on the right; the handle sits on its left edge). */
  pane?: 'first' | 'last'
}

const KEY = (id: string) => `diffstation.size.${id}`

function saved(id: string): number | null {
  const n = Number(localStorage.getItem(KEY(id)))
  return Number.isFinite(n) && n > 0 ? n : null
}

export function Splitter({ id, kind, min, minRest, label, pane: which = 'first' }: SplitterProps) {
  const ref = useRef<HTMLDivElement>(null)
  const vertical = kind !== 'height'
  const [pos, setPos] = useState<number | null>(null)
  const [size, setSize] = useState<number | null>(null)
  /** True while the handle is being dragged: the size then comes from the pointer, not from storage. */
  const dragging = useRef(false)

  const parts = () => {
    const container = ref.current?.parentElement ?? null
    const pane = (which === 'last' ? ref.current?.previousElementSibling : container?.firstElementChild) as HTMLElement | null
    return { container, pane: pane === ref.current ? null : pane }
  }

  /** Largest size the first pane may have now. */
  const maxSize = useCallback(() => {
    const { container } = parts()
    if (!container) return Infinity
    return Math.max(min, (vertical ? container.clientWidth : container.clientHeight) - minRest)
  }, [min, minRest, vertical])

  /** Set the first pane's size (null: the stylesheet's default). */
  const apply = useCallback(
    (px: number | null) => {
      const { container, pane } = parts()
      if (!container || !pane) return
      const v = px === null ? null : Math.round(Math.min(maxSize(), Math.max(min, px)))
      if (kind === 'grid') container.style.gridTemplateColumns = v === null ? '' : `${v}px minmax(0, 1fr)`
      else if (kind === 'width') pane.style.width = v === null ? '' : `${v}px`
      else pane.style.flex = v === null ? '' : `0 0 ${v}px`
      setSize(v)
    },
    [kind, min, maxSize, which]
  )

  /** Keep the handle on the pane's edge. */
  const place = useCallback(() => {
    const { pane } = parts()
    if (!pane) return
    if (which === 'last') setPos(vertical ? pane.offsetLeft : pane.offsetTop)
    else setPos(vertical ? pane.offsetLeft + pane.offsetWidth : pane.offsetTop + pane.offsetHeight)
  }, [vertical, which])

  useLayoutEffect(() => {
    const { container, pane } = parts()
    if (!container || !pane) return
    apply(saved(id))
    place()
    // Window or panel resized: keep the remembered size where it still fits.
    // (On the next frame: changing sizes inside the callback would trigger it again in the same frame.)
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        // Mid-drag the pane changes size on every move: putting the stored size back here would
        // make it flick between the old and the new size (jitter).
        if (!dragging.current) {
          const want = saved(id)
          if (want !== null) apply(want)
        }
        place()
      })
    })
    observer.observe(container)
    observer.observe(pane)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [id, apply, place])

  const commit = (px: number | null) => {
    apply(px)
    if (px === null) localStorage.removeItem(KEY(id))
    else localStorage.setItem(KEY(id), String(Math.round(Math.min(maxSize(), Math.max(min, px)))))
    place()
  }

  const onPointerDown = (e: React.PointerEvent) => {
    const { pane } = parts()
    if (!pane || e.button !== 0) return
    e.preventDefault()
    const start = vertical ? e.clientX : e.clientY
    // A pane on the right grows as the handle moves left.
    const sign = which === 'last' ? -1 : 1
    const from = vertical ? pane.getBoundingClientRect().width : pane.getBoundingClientRect().height
    const handle = ref.current!
    handle.setPointerCapture(e.pointerId)
    dragging.current = true
    document.body.classList.add(vertical ? 'resizing-x' : 'resizing-y')
    // One layout per frame, however many pointer events arrive in it.
    let frame = 0
    let latest = start
    const move = (ev: PointerEvent) => {
      latest = vertical ? ev.clientX : ev.clientY
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        apply(from + sign * (latest - start))
        place()
      })
    }
    const up = (ev: PointerEvent) => {
      cancelAnimationFrame(frame)
      dragging.current = false
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      document.body.classList.remove('resizing-x', 'resizing-y')
      commit(from + sign * ((vertical ? ev.clientX : ev.clientY) - start))
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const { pane } = parts()
    if (!pane) return
    const keys = vertical ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
    const current = vertical ? pane.getBoundingClientRect().width : pane.getBoundingClientRect().height
    let next: number | null | undefined
    const step = (e.shiftKey ? 64 : 16) * (which === 'last' ? -1 : 1)
    if (e.key === keys[0]) next = current - step
    else if (e.key === keys[1]) next = current + step
    else if (e.key === 'Home') next = min
    else if (e.key === 'End') next = maxSize()
    else if (e.key === 'Enter') next = null
    if (next === undefined) return
    e.preventDefault()
    commit(next)
  }

  return (
    <div
      ref={ref}
      className={`splitter ${vertical ? 'splitter-x' : 'splitter-y'}`}
      style={pos === null ? { display: 'none' } : vertical ? { left: pos } : { top: pos }}
      role="separator"
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-label={label}
      aria-valuenow={size ?? undefined}
      aria-valuemin={min}
      tabIndex={0}
      title="Drag to resize · double-click for the default size"
      onPointerDown={onPointerDown}
      onDoubleClick={() => commit(null)}
      onKeyDown={onKeyDown}
    />
  )
}
