/* oxlint-disable react/refs */
import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import { createServer } from 'vite'
import { JSDOM } from 'jsdom'
import { act, createElement, useRef } from 'react'

let server, dom, root, createRoot, motion
before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://wealthline.test/' })
  for (const key of ['window', 'document', 'HTMLElement', 'Event']) globalThis[key] = dom.window[key]
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false } })
  motion = await server.ssrLoadModule('/src/motion.ts')
})
afterEach(async () => {
  if (root) await act(() => root.unmount())
  root = null
  delete globalThis.window.matchMedia
  delete globalThis.document.startViewTransition
  delete dom.window.HTMLElement.prototype.animate
  delete dom.window.HTMLElement.prototype.getBoundingClientRect
})
after(async () => { await server?.close(); dom?.window.close() })

const mount = async (element) => {
  root = root ?? createRoot(document.getElementById('root'))
  await act(() => root.render(element))
}

test('withViewTransition uses startViewTransition when supported and falls back on reduced motion', () => {
  let ran = 0
  let vtCalls = 0
  globalThis.window.matchMedia = () => ({ matches: false })
  globalThis.document.startViewTransition = (cb) => { vtCalls++; cb() }
  motion.withViewTransition(() => { ran++ })
  assert.equal(vtCalls, 1)
  assert.equal(ran, 1)

  globalThis.window.matchMedia = (q) => ({ matches: q.includes('reduce') })
  motion.withViewTransition(() => { ran++ })
  assert.equal(vtCalls, 1)
  assert.equal(ran, 2)
})

test('useSlidingPill places and animates .motion-pill between active buttons and respects reduced motion', async () => {
  const animations = []
  dom.window.HTMLElement.prototype.animate = function (keyframes, options) {
    const anim = { keyframes, options, cancel() { this.cancelled = true } }
    animations.push(anim)
    return anim
  }
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains('segmented')) return { left: 0, top: 0, width: 200, height: 36, right: 200, bottom: 36 }
    if (this.textContent === 'A') return { left: 4, top: 4, width: 80, height: 28, right: 84, bottom: 32 }
    if (this.textContent === 'B') return { left: 90, top: 4, width: 100, height: 28, right: 190, bottom: 32 }
    return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }
  }

  function Segmented({ active }) {
    const ref = useRef(null)
    motion.useSlidingPill(ref, active, 'button.on')
    return createElement('div', { ref, className: 'segmented' },
      createElement('span', { className: 'motion-pill', 'aria-hidden': 'true' }),
      createElement('button', { className: active === 'a' ? 'on' : '' }, 'A'),
      createElement('button', { className: active === 'b' ? 'on' : '' }, 'B'),
    )
  }

  globalThis.window.matchMedia = () => ({ matches: false })
  await mount(createElement(Segmented, { active: 'a' }))
  await mount(createElement(Segmented, { active: 'b' }))
  const pill = document.querySelector('.segmented .motion-pill')
  assert.equal(animations.length, 1)
  assert.equal(animations[0].options.easing, motion.EASE_EMPHASIS)
  assert.equal(pill.style.left, '90px')
  assert.equal(pill.style.width, '100px')

  // Reduced motion skips transform animation.
  globalThis.window.matchMedia = (q) => ({ matches: q.includes('reduce') })
  await mount(createElement(Segmented, { active: 'a' }))
  assert.equal(animations.length, 1)
})

test('useFlipList animates reordered [data-flip-key] items and cancels in-flight animations on rapid updates', async () => {
  const animations = []
  let posA = 0
  let posB = 40
  dom.window.HTMLElement.prototype.animate = function (keyframes, options) {
    const anim = { keyframes, options, cancelled: false, cancel() { this.cancelled = true } }
    animations.push(anim)
    return anim
  }
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    const k = this.getAttribute('data-flip-key')
    if (k === 'a') return { left: 0, top: posA, width: 200, height: 36, right: 200, bottom: posA + 36 }
    if (k === 'b') return { left: 0, top: posB, width: 200, height: 36, right: 200, bottom: posB + 36 }
    return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }
  }

  function List({ items }) {
    const ref = useRef(null)
    motion.useFlipList(ref, items.join(','))
    return createElement('div', { ref },
      items.map((id) => createElement('div', { key: id, 'data-flip-key': id }, id)),
    )
  }

  globalThis.window.matchMedia = () => ({ matches: false })
  await mount(createElement(List, { items: ['a', 'b'] }))
  posA = 40
  posB = 0
  await mount(createElement(List, { items: ['b', 'a'] }))
  assert.equal(animations.length, 2)
  assert.equal(animations[0].options.easing, motion.EASE_IN_OUT)

  posA = 0
  posB = 40
  await mount(createElement(List, { items: ['a', 'b'] }))
  assert.ok(animations[0].cancelled)
  assert.ok(animations[1].cancelled)
})
