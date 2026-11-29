import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import { createServer } from 'vite'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'

let server, dom, root, createRoot, Accounts, AccountDetail, Overview, model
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
