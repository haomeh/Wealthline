import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createServer } from 'vite'
import { statementKeyStore } from './helpers/statement-key-store.mjs'

let server, dom, root, createRoot, App, Overview, model
const originalFetch = globalThis.fetch

before(async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://wealthline.test/' })
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLAnchorElement', 'Event', 'MouseEvent', 'PopStateEvent', 'localStorage', 'sessionStorage']) globalThis[key] = dom.window[key]
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  window.scrollTo = () => {}
  globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0)
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false } })
  App = (await server.ssrLoadModule('/src/App.tsx')).default
  ;({ Overview } = await server.ssrLoadModule('/src/views/Overview.tsx'))
  model = await server.ssrLoadModule('/src/model.ts')
})

beforeEach(() => {
  globalThis.indexedDB = statementKeyStore()
  window.history.replaceState(null, '', '/')
})

afterEach(async () => {
  if (root) await act(() => root.unmount())
  root = null
  globalThis.fetch = originalFetch
  localStorage.clear()
  sessionStorage.clear()
  delete globalThis.indexedDB
})

after(async () => {
  await server?.close()
  dom?.window.close()
})

const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)) })
const button = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)
const click = async (node) => { assert.ok(node); await act(async () => node.click()); await settle() }

test('Overview empty-accounts view includes first-use guidance', async () => {
  root = createRoot(document.getElementById('root'))
  await act(async () => {
    root.render(createElement(Overview, {
      data: model.emptyData(),
      cashflowReadiness: 'ready',
      onGoRates() {},
      onNewAccount() {},
      onImport() {},
      onOpenAccount() {},
    }))
  })
  await settle()
  assert.match(document.body.textContent, /建立銀行或投資帳戶/)
  assert.match(document.body.textContent, /財務待辦/)
  assert.match(document.body.textContent, /每月核對/)
})

test('read-only synthetic demo is accessible without login, isolated from real storage and network, and exits cleanly', async () => {
  let fetchCalls = 0
  globalThis.fetch = async () => {
    fetchCalls++
    throw new Error('network must not be called in demo mode')
  }
  localStorage.setItem('wealthline-real-sentinel', 'keep-untouched')
  const beforeKeys = Object.keys(localStorage)

  root = createRoot(document.getElementById('root'))
  await act(async () => { root.render(createElement(App)) })
  await settle()

  assert.match(document.body.textContent, /首次使用建議/)
  assert.match(document.body.textContent, /預覽資產總覽、走勢圖、配置圖、帳戶明細與財務待辦/)
  assert.doesNotMatch(document.body.textContent, /熟悉總覽與每月核對流程/)
  await click(button('瀏覽唯讀示範（合成資料）'))

  const banner = document.querySelector('[aria-label="唯讀示範模式"]')
  assert.ok(banner, 'read-only demo banner should be visible')
  assert.match(banner.textContent, /唯讀示範模式（合成範例資料）/)
  assert.equal(window.location.pathname, '/', 'demo mode must stay outside live app routes')
  assert.equal(document.querySelector('.shell'), null, 'demo mode must not mount the live app shell')
  assert.equal(document.querySelectorAll('a, input, form').length, 0, 'demo mode must not expose live links or write/import inputs')
  assert.deepEqual(
    [...document.querySelectorAll('button')].map((b) => b.textContent),
    ['離開示範'],
    'demo mode must expose only the exit action without write or import controls',
  )
  assert.match(document.body.textContent, /淨資產/)
  assert.match(document.body.textContent, /總資產/)
  assert.match(document.body.textContent, /總負債/)
  assert.match(document.body.textContent, /NT\$ 944,000/)
  assert.match(document.body.textContent, /NT\$ 1,094,000/)
  assert.match(document.body.textContent, /NT\$ 150,000/)

  const trendSection = document.querySelector('[aria-label="示範資產走勢"]')
  assert.ok(trendSection, 'demo asset trend section should be visible')
  const trendSvg = trendSection.querySelector('svg[role="img"]')
  assert.ok(trendSvg, 'demo asset trend chart should expose an accessible img SVG')
  assert.match(trendSvg.getAttribute('aria-label') ?? '', /資產走勢圖：共 3 筆紀錄/)
  assert.match(trendSvg.getAttribute('aria-label') ?? '', /NT\$ 1,030,000.*NT\$ 1,094,000/)
  const trendTable = trendSection.querySelector('table[aria-label="資產走勢數值明細"]')
  assert.ok(trendTable, 'demo asset trend should expose an accessible data table')
  assert.equal(trendTable.querySelectorAll('tbody tr').length, 3)

  const allocSection = document.querySelector('[aria-label="示範資產配置"]')
  assert.ok(allocSection, 'demo asset allocation section should be visible')
  const allocDonut = allocSection.querySelector('.donut[role="img"]')
  assert.ok(allocDonut, 'demo asset allocation donut should expose role="img"')
  assert.match(allocDonut.getAttribute('aria-label') ?? '', /現金與外幣活存 45\.7%/)
  assert.match(allocDonut.getAttribute('aria-label') ?? '', /國內股票 \(台股\) 33\.8%/)
  assert.match(allocDonut.getAttribute('aria-label') ?? '', /海外股票 \(美股\) 20\.5%/)
  const currencyBar = allocSection.querySelector('.tile-bar[role="img"]')
  assert.ok(currencyBar, 'demo currency exposure bar should expose role="img"')
  assert.match(currencyBar.getAttribute('aria-label') ?? '', /TWD 79\.5%.*USD 20\.5%/)

  assert.match(document.body.textContent, /範例薪轉銀行/)
  assert.match(document.body.textContent, /範例台股證券/)
  assert.match(document.body.textContent, /範例海外券商/)
  assert.match(document.body.textContent, /財務待辦/)
  assert.match(document.body.textContent, /銀行流水未分類\s*1\s*筆/)
  assert.match(document.body.textContent, /信用卡消費未分類\s*1\s*筆/)
  assert.equal(fetchCalls, 0, 'demo mode must not trigger network fetches')
  assert.equal(localStorage.getItem('wealthline-real-sentinel'), 'keep-untouched')
  assert.deepEqual(Object.keys(localStorage), beforeKeys, 'demo mode must not write to localStorage')

  await click(button('離開示範'))
  assert.equal(document.querySelector('[aria-label="唯讀示範模式"]'), null)
  assert.equal(window.location.pathname, '/')
  assert.ok(button('瀏覽唯讀示範（合成資料）'), 'should return to signed-out landing page')
  assert.equal(localStorage.getItem('wealthline-real-sentinel'), 'keep-untouched')
  assert.equal(fetchCalls, 0)
})
