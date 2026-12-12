import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'

export const EASE_EMPHASIS = 'cubic-bezier(.32, .72, 0, 1)'
export const EASE_IN_OUT = 'ease-in-out'

export type SlideDirection = 'left' | 'right'
export type MobileTabTransition = {
  scope: 'bottom-tab' | 'cashflow-tab'
  direction: SlideDirection
}

type ViewTransitionHandle = {
  finished?: Promise<unknown>
  skipTransition?: () => void
}

let activeTransition: ViewTransitionHandle | null = null

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

export function isPhoneViewport(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 760px)').matches
}

export function isMobileShellViewport(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 899px)').matches
}

export function canUseViewTransition(): boolean {
  return typeof document !== 'undefined'
    && typeof (document as Document & { startViewTransition?: unknown }).startViewTransition === 'function'
    && !prefersReducedMotion()
}

/** Runs a DOM/route update inside View Transitions API when supported and motion is enabled. */
export function withViewTransition(update: () => void, mobileTransition?: MobileTabTransition): void {
  const doc = typeof document !== 'undefined'
    ? (document as Document & { startViewTransition?: (cb: () => void) => ViewTransitionHandle })
    : undefined
  if (!doc?.startViewTransition || prefersReducedMotion()) {
    update()
    return
  }
  const root = doc.documentElement
  const scoped = mobileTransition && isMobileShellViewport() ? mobileTransition : undefined
  if (activeTransition) {
    try { activeTransition.skipTransition?.() } catch { /* ignore */ }
    activeTransition = null
  }
  if (scoped) root.dataset.vt = `${scoped.scope}-${scoped.direction}`
  else delete root.dataset.vt

  try {
    const vt = doc.startViewTransition(() => {
      try {
        flushSync(update)
      } catch {
        update()
      }
    })
    activeTransition = vt
    if (vt?.finished && typeof vt.finished.catch === 'function') {
      void vt.finished.catch(() => {}).finally(() => {
        if (activeTransition === vt) {
          activeTransition = null
          delete root.dataset.vt
        }
      })
    } else if (vt?.finished && typeof vt.finished.finally === 'function') {
      void vt.finished.finally(() => {
        if (activeTransition === vt) {
          activeTransition = null
          delete root.dataset.vt
        }
      })
    } else if (scoped) {
      delete root.dataset.vt
    }
  } catch {
    activeTransition = null
    delete root.dataset.vt
    update()
  }
}

/**
 * Slides a shared `.motion-pill` indicator between active buttons inside `containerRef`
 * without moving the buttons' hitboxes. Resizes reposition statically without animation.
 */
export function useSlidingPill(
  containerRef: RefObject<HTMLElement | null>,
  activeKey: string | number | boolean,
  selector = '.on, .active',
): void {
  const prevRect = useRef<DOMRect | null>(null)
  const prevKey = useRef(activeKey)
  const animRef = useRef<Animation | null>(null)

  const placePill = (container: HTMLElement, active: HTMLElement) => {
    const pill = container.querySelector<HTMLElement>(':scope > .motion-pill')
    if (!pill) return null
    const cRect = container.getBoundingClientRect()
    const aRect = active.getBoundingClientRect()
    pill.style.left = `${aRect.left - cRect.left}px`
    pill.style.top = `${aRect.top - cRect.top}px`
    pill.style.width = `${aRect.width}px`
    pill.style.height = `${aRect.height}px`
    pill.style.opacity = aRect.width > 0 && aRect.height > 0 ? '1' : '0'
    return { pill, aRect }
  }

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    const active = container.querySelector<HTMLElement>(selector)
    if (!active) {
      const pill = container.querySelector<HTMLElement>(':scope > .motion-pill')
      if (pill) pill.style.opacity = '0'
      prevRect.current = null
      prevKey.current = activeKey
      return
    }

    const placed = placePill(container, active)
    const oldRect = prevRect.current
    const changed = prevKey.current !== activeKey
    prevRect.current = active.getBoundingClientRect()
    prevKey.current = activeKey

    if (!placed || !oldRect || !changed || prefersReducedMotion() || typeof placed.pill.animate !== 'function') return
    const { pill, aRect } = placed
    if (aRect.width === 0 || oldRect.width === 0) return

    const dx = oldRect.left - aRect.left
    const dy = oldRect.top - aRect.top
    const sx = oldRect.width / aRect.width
    const sy = oldRect.height / aRect.height
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.02 && Math.abs(sy - 1) < 0.02) return

    animRef.current?.cancel()
    const duration = isPhoneViewport() ? 420 : 280
    // Midpoint stretches horizontally while compressing height ~15% for tactile pill momentum.
    const horizontal = Math.abs(dx) >= Math.abs(dy)
    animRef.current = pill.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
        {
          transform: horizontal
            ? `translate(${dx * 0.45}px, ${dy * 0.45}px) scale(${Math.max(1, (sx + 1) / 2 * 1.08)}, 0.85)`
            : `translate(${dx * 0.45}px, ${dy * 0.45}px) scale(0.88, ${Math.max(1, (sy + 1) / 2 * 1.08)})`,
          offset: 0.45,
        },
        { transform: 'translate(0, 0) scale(1, 1)' },
      ],
      { duration, easing: EASE_EMPHASIS },
    )
  }, [containerRef, activeKey, selector])

  // Static exemption: window resize / responsive breakpoint changes reposition without animation.
  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      const active = container.querySelector<HTMLElement>(selector)
      if (!active) return
      animRef.current?.cancel()
      placePill(container, active)
      prevRect.current = active.getBoundingClientRect()
    })
    ro.observe(container)
    return () => ro.disconnect()
  }, [containerRef, selector])
}

/**
 * FLIP list/grid reordering for `[data-flip-key]` children inside `containerRef`.
 * Caps at 50 items to keep large ledgers responsive, and cancels in-flight animations on rapid updates.
 */
export function useFlipList(containerRef: RefObject<HTMLElement | null>, signature: string): void {
  const prevRects = useRef<Map<string, DOMRect>>(new Map())
  const prevSig = useRef(signature)
  const anims = useRef<Animation[]>([])

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    const items = [...container.querySelectorAll<HTMLElement>('[data-flip-key]')]
    const nextRects = new Map<string, DOMRect>()
    for (const el of items) {
      const k = el.dataset.flipKey
      if (k) nextRects.set(k, el.getBoundingClientRect())
    }

    const oldRects = prevRects.current
    const changed = prevSig.current !== signature
    prevRects.current = nextRects
    prevSig.current = signature

    if (!changed || oldRects.size === 0 || items.length > 50 || prefersReducedMotion()) return

    for (const a of anims.current) a.cancel()
    anims.current = []

    const duration = isPhoneViewport() ? 320 : 220
    for (const el of items) {
      if (typeof el.animate !== 'function') continue
      const k = el.dataset.flipKey
      const old = k ? oldRects.get(k) : undefined
      const now = k ? nextRects.get(k) : undefined
      if (!old || !now) continue
      const dx = old.left - now.left
      const dy = old.top - now.top
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
      anims.current.push(
        el.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
          { duration, easing: EASE_IN_OUT },
        ),
      )
    }
  }, [containerRef, signature])
}
