import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import { createServer } from 'vite'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'

let server, dom, root, createRoot, Accounts, AccountDetail, Overview, Sparkline, TrendChart, QuantityHistory, model
const originalFetch = globalThis.fetch
before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: 'https://wealthline.test/' })
  for (const key of ['window', 'document', 'HTMLElement', 'Event', 'MouseEvent', 'KeyboardEvent']) globalThis[key] = dom.window[key]
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false }
  globalThis.fetch = () => Promise.reject(new Error('offline'))
  ;({ createRoot } = await import('react-dom/client'))
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false } })
  ;({ Accounts } = await server.ssrLoadModule('/src/views/Accounts.tsx'))
  ;({ AccountDetail } = await server.ssrLoadModule('/src/views/AccountDetail.tsx'))
  ;({ Overview } = await server.ssrLoadModule('/src/views/Overview.tsx'))
  ;({ Sparkline } = await server.ssrLoadModule('/src/views/Sparkline.tsx'))
  ;({ TrendChart } = await server.ssrLoadModule('/src/views/TrendChart.tsx'))
  ;({ QuantityHistory } = await server.ssrLoadModule('/src/views/QuantityHistory.tsx'))
  model = await server.ssrLoadModule('/src/model.ts')
})
afterEach(async () => { if (root) await act(() => root.unmount()); root = null; delete globalThis.confirm })
after(async () => { globalThis.fetch = originalFetch; await server?.close(); dom?.window.close() })

const mount = async (element) => {
  root = root ?? createRoot(document.getElementById('root'))
  await act(() => root.render(element))
}
const button = (text, scope = document) => [...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === text)
const click = async (element) => { assert.ok(element); await act(async () => element.click()) }
const type = async (input, value) => {
  assert.ok(input)
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
}
const cash = (id, currency, quantity) => ({ id, type: 'cash', symbol: '', currency, quantity, price: 1 })
const holding = (id, symbol) => ({ id, type: 'holding', symbol, quantity: 10, price: 100, currency: 'TWD' })

test('deleting an account asks in an in-app dialog with the name and affected positions, never confirm()', async () => {
  globalThis.confirm = () => { throw new Error('native confirm() must not be used') }
  const broker = { id: 'broker', name: 'Broker', kind: 'investment', category: '股票', country: 'TW', positions: [cash('c1', 'TWD', 5), holding('h1', '0050'), holding('h2', '2330')] }
  const other = { id: 'bank', name: 'Bank', kind: 'bank', category: '現金與外幣活存', country: 'TW', positions: [] }
  let data = { ...model.emptyData(), accounts: [broker, other] }
  const views = []
  const render = () => mount(createElement(Accounts, {
    data, onChange(next) { data = next }, view: { page: 'edit', id: 'broker' }, setView(v) { views.push(v) }, onBack() {}, onRefreshPrices: async () => {}, priceError: '',
  }))
  await render()

  await click(button('刪除帳戶'))
  let dialog = document.querySelector('dialog.confirm-delete')
  assert.ok(dialog?.open)
  assert.equal(dialog.getAttribute('aria-labelledby'), 'delete-account-title')
  assert.match(dialog.querySelector('#delete-account-title').textContent, /刪除帳戶「Broker」/)
  assert.match(dialog.textContent, /3 筆餘額與持倉（1 個幣別餘額、2 檔持倉）/)
  // The safe choice comes first so the modal's initial focus lands on it.
  assert.equal(dialog.querySelector('button').textContent, '取消')

  // Cancel (button or Escape) keeps the account.
  await click(button('取消', dialog))
  assert.equal(document.querySelector('dialog.confirm-delete'), null)
  await click(button('刪除帳戶'))
  dialog = document.querySelector('dialog.confirm-delete')
  await act(async () => dialog.dispatchEvent(new dom.window.Event('cancel', { cancelable: true })))
  assert.equal(document.querySelector('dialog.confirm-delete'), null)
  assert.equal(data.accounts.length, 2)

  await click(button('刪除帳戶'))
  await click(button('確認刪除', document.querySelector('dialog.confirm-delete')))
  assert.deepEqual(data.accounts.map((a) => a.id), ['bank'])
  assert.deepEqual(views.at(-1), { page: 'list' })
})

test('an account without positions says so in the delete dialog', async () => {
  const empty = { id: 'empty', name: 'Empty', kind: 'bank', category: '現金與外幣活存', country: 'TW', positions: [] }
  await mount(createElement(Accounts, {
    data: { ...model.emptyData(), accounts: [empty] }, onChange() {}, view: { page: 'edit', id: 'empty' }, setView() {}, onBack() {}, onRefreshPrices: async () => {}, priceError: '',
  }))
  await click(button('刪除帳戶'))
  assert.match(document.querySelector('dialog.confirm-delete').textContent, /這個帳戶沒有餘額或持倉/)
})

const detailProps = (account, onChange) => ({ data: { ...model.emptyData(), accounts: [account], fxRates: { USD: 31 } }, account, onChange, onEdit() {}, onBack() {}, onRefreshPrices: async () => {}, priceError: '' })

test('a bank account without currencies opens the inline add-currency form and adds a balance in place', async () => {
  let account = { id: 'bank', name: 'Bank', kind: 'bank', category: '現金與外幣活存', country: 'TW', positions: [] }
  const render = () => mount(createElement(AccountDetail, detailProps(account, (next) => { account = next })))
  await render()
  const form = document.querySelector('form.add-currency')
  assert.ok(form, 'form starts open for a bank account with no currency')
  const chips = [...form.querySelectorAll('.choices button')].map((b) => b.textContent)
  assert.deepEqual(chips, model.COMMON_CURRENCIES)
  const submit = button('＋ 新增', form)
  assert.equal(submit.disabled, true)

  await click(button('USD', form))
  assert.equal(button('USD', form).getAttribute('aria-pressed'), 'true')
  await type(form.querySelector('input[aria-label="新幣別餘額"]'), '1,250.5')
  await click(button('＋ 新增', form))
  const added = account.positions.find((p) => p.currency === 'USD')
  assert.deepEqual({ ...added, id: undefined }, { id: undefined, type: 'cash', currency: 'USD', symbol: '', quantity: 1250.5, price: 1 })
  assert.ok(added.id)

  await render()
  assert.ok(document.querySelector('input[aria-label="USD 餘額"]'))
  assert.equal(document.querySelector('form.add-currency'), null, 'closes after adding')
  await click(button('＋ 新增幣別'))
  const reopened = document.querySelector('form.add-currency')
  assert.ok(!button('USD', reopened), 'existing currencies are not offered again')
  await type(reopened.querySelector('input[aria-label="幣別代碼"]'), 'usd')
  assert.equal(button('＋ 新增', reopened).disabled, true)
  assert.match(reopened.querySelector('.hint').textContent, /已經有 USD 餘額/)
  await type(reopened.querySelector('input[aria-label="幣別代碼"]'), 'gbp')
  await click(button('＋ 新增', reopened))
  assert.deepEqual(account.positions.map((p) => [p.currency, p.quantity]), [['USD', 1250.5], ['GBP', 0]])
})

test('an investment account keeps the add-currency form collapsed until asked', async () => {
  const account = { id: 'broker', name: 'Broker', kind: 'investment', category: '股票', country: 'TW', positions: [] }
  await mount(createElement(AccountDetail, detailProps(account, () => {})))
  assert.equal(document.querySelector('form.add-currency'), null)
  await click(button('＋ 新增幣別'))
  assert.ok(document.querySelector('form.add-currency'))
  await click(button('取消', document.querySelector('form.add-currency')))
  assert.equal(document.querySelector('form.add-currency'), null)
})

test('the overview timeline summary shows the node count and which node is on screen', async () => {
  const now = new Date()
  const ago = (days) => new Date(now.getTime() - days * 86400000)
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const bank = { id: 'bank', name: 'Bank', kind: 'bank', category: '現金與外幣活存', country: 'TW', positions: [cash('c1', 'TWD', 1000)] }
  const snapshot = (d, total) => ({ date: iso(d), at: d.toISOString(), total, accounts: [{ id: 'bank', name: 'Bank', value: total }], categories: { 現金與外幣活存: total } })
  const data = { ...model.emptyData(), accounts: [bank], history: { changes: [], snapshots: [snapshot(ago(40), 800), snapshot(ago(20), 900)] } }
  const noop = () => {}
  await mount(createElement(Overview, { data, onGoRates: noop, onNewAccount: noop, onImport: noop, onOpenAccount: noop }))
  const summary = () => document.querySelector('.timeline-browse > summary')
  assert.match(summary().textContent, /瀏覽過去的資產/)
  assert.match(summary().querySelector('.timeline-count').textContent, /3 個節點/)
  assert.equal(summary().querySelector('.timeline-node-badge').textContent, '顯示中：目前')
  assert.ok(!document.querySelector('.timeline-browse').classList.contains('viewing-past'))

  const select = document.querySelector('.timeline-controls select')
  await act(async () => {
    select.value = iso(ago(40))
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  assert.ok(document.querySelector('.timeline-browse').classList.contains('viewing-past'))
  assert.equal(summary().querySelector('.timeline-node-badge').textContent, `顯示中：${iso(ago(40)).replaceAll('-', '/')}原始快照`)
})

test('Accounts marks each account last updated date and highlights stale or unrecorded accounts', async () => {
  const ago = (days) => { const d = new Date(); d.setDate(d.getDate() - days); return d }
  const freshBank = { id: 'fresh', name: 'Fresh Bank', kind: 'bank', category: '現金與外幣活存', country: 'TW', positions: [cash('c1', 'TWD', 1000)] }
  const staleBank = { id: 'stale', name: 'Stale Bank', kind: 'bank', category: '現金與外幣活存', country: 'TW', positions: [cash('c2', 'TWD', 500)] }
  const unrecorded = { id: 'none', name: 'New Bank', kind: 'bank', category: '現金與外幣活存', country: 'TW', positions: [cash('c3', 'TWD', 200)] }
  const change = (accountId, at) => ({
    at: at.toISOString(), accountId, account: accountId, type: 'cash', symbol: 'TWD', currency: 'TWD',
    before: null, after: { quantity: 100, price: 1 },
  })
  const data = {
    ...model.emptyData(),
    accounts: [freshBank, staleBank, unrecorded],
    history: {
      changes: [
        change('fresh', ago(2)),
        change('stale', ago(45)),
        // No-op change entry (same quantity and price) must not count as an update.
        {
          at: new Date().toISOString(), accountId: 'stale', account: 'stale', type: 'cash', symbol: 'TWD', currency: 'TWD',
          before: { quantity: 500, price: 1 }, after: { quantity: 500, price: 1 },
        },
      ],
      // Today's snapshot (e.g. from an FX rate refresh) must not mark unrecorded or stale accounts as updated today.
      snapshots: [{
        date: new Date().toISOString().slice(0, 10),
        at: new Date().toISOString(),
        total: 1700,
        accounts: [
          { id: 'fresh', name: 'Fresh Bank', value: 1000 },
          { id: 'stale', name: 'Stale Bank', value: 500 },
          { id: 'none', name: 'New Bank', value: 200 },
        ],
        categories: { 現金與外幣活存: 1700 },
      }],
    },
  }
  await mount(createElement(Accounts, {
    data, onChange() {}, view: { page: 'list' }, setView() {}, onBack() {}, onRefreshPrices: async () => {}, priceError: '',
  }))
  const rows = [...document.querySelectorAll('button.account-row')]
  const rowOf = (name) => rows.find((r) => r.querySelector('.name')?.textContent === name)
  const freshUpd = rowOf('Fresh Bank').querySelector('.updated')
  const staleUpd = rowOf('Stale Bank').querySelector('.updated')
  const noneUpd = rowOf('New Bank').querySelector('.updated')
  assert.equal(freshUpd.textContent, '2 天前')
  assert.ok(!freshUpd.classList.contains('stale'))
  assert.ok(staleUpd.classList.contains('stale'))
  assert.equal(noneUpd.textContent, '尚未紀錄')
  assert.ok(noneUpd.classList.contains('stale'))
})

test('Sparkline shows date, value, and delta from previous point on pointer interaction', async () => {
  const points = [
    { date: '2026-11-01', value: 100000 },
    { date: '2026-11-15', value: 125000 },
    { date: '2026-11-30', value: 120000 },
  ]
  await mount(createElement(Sparkline, { points, currency: 'NT$', label: '測試曲線' }))
  const svg = document.querySelector('svg.sparkline')
  assert.ok(svg)
  svg.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, height: 100, right: 200, bottom: 100 })
  assert.match(document.querySelector('.sparkline-readout').textContent, /點選或滑動曲線查看各日變化/)

  const fire = (type, clientX, pointerType = 'mouse') => act(async () => {
    const ev = new dom.window.MouseEvent(type, { bubbles: true, clientX })
    Object.defineProperty(ev, 'pointerType', { value: pointerType })
    svg.dispatchEvent(ev)
  })
  await fire('pointerdown', 100, 'touch')
  assert.match(document.querySelector('.sparkline-readout').textContent, /2026\/11\/15.*NT\$ 125,000.*較前筆 \+NT\$ 25,000 \(\+25\.0%\)/)
  const dot = document.querySelector('.sparkline-dot')
  assert.ok(dot && dot.tagName.toLowerCase() === 'span')
  assert.equal(dot.style.left, '50%')
  // Lifting a touch finger keeps the inspected point visible.
  await fire('pointerout', 100, 'touch')
  assert.match(document.querySelector('.sparkline-readout').textContent, /2026\/11\/15/)
  // Mouse leave clears it.
  await fire('pointerout', 100, 'mouse')
  assert.match(document.querySelector('.sparkline-readout').textContent, /點選或滑動曲線查看各日變化/)
})

test('TrendChart activates tooltip on touch pointerdown and keeps it on touch pointerleave', async () => {
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb }
    observe() { this.cb([{ contentRect: { width: 400 } }]) }
    disconnect() {}
  }
  await mount(createElement(TrendChart, {
    dates: ['2026-11-01', '2026-11-15'],
    series: [{ key: 'total', label: '總資產', color: '#2b6cb0', values: [1000, 1500] }],
  }))
  const hit = document.querySelector('.trend svg rect[fill="transparent"]')
  assert.ok(hit)
  hit.getBoundingClientRect = () => ({ left: 50, width: 344, top: 0, height: 260, right: 394, bottom: 260 })
  const fire = (type, clientX, pointerType) => act(async () => {
    const ev = new dom.window.MouseEvent(type, { bubbles: true, clientX })
    Object.defineProperty(ev, 'pointerType', { value: pointerType })
    hit.dispatchEvent(ev)
  })
  await fire('pointerdown', 390, 'touch')
  assert.match(document.querySelector('.trend-tip')?.textContent ?? '', /2026\/11\/15/)
  assert.match(document.querySelector('.trend-tip')?.textContent ?? '', /較前點 \+NT\$ 500 \(\+50\.0%\)/)
  await fire('pointerdown', 50, 'touch')
  assert.match(document.querySelector('.trend-tip')?.textContent ?? '', /2026\/11\/1.*首筆紀錄/)
  await fire('pointerdown', 390, 'touch')
  await fire('pointerout', 390, 'touch')
  assert.match(document.querySelector('.trend-tip')?.textContent ?? '', /2026\/11\/15/)
})

test('TrendChart shows signed delta from previous non-null point in single and multi-series tooltips', async () => {
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb }
    observe() { this.cb([{ contentRect: { width: 400 } }]) }
    disconnect() {}
  }
  await mount(createElement(TrendChart, {
    dates: ['2026-11-01', '2026-11-10', '2026-11-20'],
    series: [
      { key: 'a', label: '帳戶 A', color: '#2b6cb0', values: [1000, null, 800] },
      { key: 'b', label: '帳戶 B', color: '#38a169', values: [2000, 2500, 2500] },
    ],
  }))
  const hit = document.querySelector('.trend svg rect[fill="transparent"]')
  hit.getBoundingClientRect = () => ({ left: 50, width: 344, top: 0, height: 260, right: 394, bottom: 260 })
  await act(async () => {
    const ev = new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 390 })
    Object.defineProperty(ev, 'pointerType', { value: 'mouse' })
    hit.dispatchEvent(ev)
  })
  const rows = [...document.querySelectorAll('.trend-tip .tip-row')].map((el) => el.textContent)
  assert.equal(rows.length, 2)
  assert.match(rows[0], /帳戶 B.*NT\$ 2,500.*NT\$ 0 \(0\.0%\)/)
  assert.match(rows[1], /帳戶 A.*NT\$ 800.*−NT\$ 200 \(−20\.0%\)/)
})

test('Overview total-mode TrendChart tooltip lists increased and decreased accounts vs previous point', async () => {
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb }
    observe() { this.cb([{ contentRect: { width: 400 } }]) }
    disconnect() {}
  }
  const prevDate = new Date(Date.now() - 5 * 86400_000).toISOString().slice(0, 10)
  const d = {
    ...model.emptyData(),
    accounts: [
      { id: 'a1', name: '中信活存', kind: 'bank', country: 'TW', category: '現金與外幣活存', positions: [{ id: 'p1', type: 'cash', currency: 'TWD', symbol: '', quantity: 15000, price: 1 }] },
      { id: 'a2', name: '富邦證券', kind: 'investment', country: 'TW', category: '股票', positions: [{ id: 'p2', type: 'cash', currency: 'TWD', symbol: '', quantity: 8000, price: 1 }] },
    ],
    history: {
      changes: [],
      snapshots: [
        {
          date: prevDate,
          at: `${prevDate}T12:00:00`,
          total: 20000,
          accounts: [
            { id: 'a1', name: '中信活存', value: 10000 },
            { id: 'a2', name: '富邦證券', value: 10000 },
          ],
          categories: { 現金與外幣活存: 10000, 股票: 10000 },
        },
      ],
    },
  }
  const noop = () => {}
  await mount(createElement(Overview, { data: d, onGoRates: noop, onNewAccount: noop, onImport: noop, onOpenAccount: noop }))
  const hit = document.querySelector('.snapshot-timeline .trend svg rect[fill="transparent"]')
  assert.ok(hit)
  hit.getBoundingClientRect = () => ({ left: 50, width: 344, top: 0, height: 260, right: 394, bottom: 260 })
  await act(async () => {
    const ev = new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 390 })
    Object.defineProperty(ev, 'pointerType', { value: 'mouse' })
    hit.dispatchEvent(ev)
  })
  const subrows = [...document.querySelectorAll('.snapshot-timeline .trend-tip .tip-subrow')].map((el) => el.textContent)
  assert.equal(subrows.length, 2)
  assert.match(subrows[0], /中信活存\+NT\$ 5,000/)
  assert.match(subrows[1], /富邦證券−NT\$ 2,000/)
})

test('QuantityHistory calendar highlights recorded days, periods, and lets empty days start prefilled entry', async () => {
  const requests = []
  const data = {
    ...model.emptyData(),
    accounts: [{ id: 'a1', name: 'Broker', kind: 'investment', category: '股票', country: 'TW', positions: [holding('h1', '0050')] }],
    history: {
      changes: [],
      snapshots: [],
      holdingPeriods: [{
        id: 'p1', start: '2026-10-05', end: '2026-10-10', timeZone: 'Asia/Taipei',
        accountId: 'a1', account: 'Broker', category: '股票', country: 'TW',
        type: 'holding', symbol: '0050', currency: 'TWD', quantity: 10,
      }],
      quantityDays: [{
        date: '2026-10-03', updatedAt: '2026-10-03T10:00:00Z',
        entries: [{ accountId: 'a1', account: 'Broker', category: '股票', country: 'TW', type: 'holding', symbol: '0050', currency: 'TWD', quantity: 5 }],
      }],
    },
  }
  await mount(createElement(QuantityHistory, { data, onChange() {}, onRequest(req) { requests.push(req) } }))
  const cal = document.querySelector('.quantity-calendar')
  assert.ok(cal)
  const day3 = cal.querySelector('[data-qcal-date="2026-10-03"]')
  const day6 = cal.querySelector('[data-qcal-date="2026-10-06"]')
  assert.ok(day3.classList.contains('has-single'))
  assert.ok(day3.classList.contains('selected'))
  assert.ok(day6.classList.contains('in-period'))
  assert.match(document.querySelector('.qcal-selected').textContent, /2026-10-03 · 單日補登/)

  await click(day6)
  assert.match(document.querySelector('.qcal-selected').textContent, /2026-10-06/)
  assert.match(document.querySelector('.qcal-selected').textContent, /涵蓋 1 個持有期間/)
  await click(button('＋ 補登這天數量'))
  assert.equal(requests.at(-1)?.date, '2026-10-06')

  await click(button('全部列表'))
  assert.equal(document.querySelector('.quantity-calendar'), null)
  assert.ok(document.querySelector('[data-period-management="true"]'))
})
